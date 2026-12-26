"""FastAPI router for Genie: chat SSE, session state/reset, live tracking."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import sys
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Make repo root and backend importable when this module is mounted from backend/app.
_ROOT = Path(__file__).resolve().parents[1]
_BACKEND = _ROOT / "backend"
for _p in (str(_ROOT), str(_BACKEND)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from fastapi import APIRouter, Request  # noqa: E402
from fastapi.responses import StreamingResponse  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.errors import err  # noqa: E402
from app.services.auth import user_from_token  # noqa: E402

from .checkpoint import make_memory_checkpointer, postgres_checkpointer_async  # noqa: E402
from .config import MCP_URL  # noqa: E402
from .graph import Agent, PROVIDER_FAILURE_MESSAGE  # noqa: E402
from .mcp_client import StreamableHTTPMCPClient  # noqa: E402
from .providers import build_default_llm  # noqa: E402

logger = logging.getLogger("twiggy.agent.api")

RATE_LIMIT = int(os.environ.get("AGENT_RATE_LIMIT", "30"))
RATE_WINDOW_SECONDS = float(os.environ.get("AGENT_RATE_WINDOW_SECONDS", "60"))
MAX_MESSAGE_CHARS = int(os.environ.get("AGENT_MAX_MESSAGE_CHARS", "2000"))
MAX_CONCURRENT_STREAMS = int(os.environ.get("AGENT_MAX_CONCURRENT_STREAMS", "3"))
TRACK_POLL_SECONDS = float(os.environ.get("TRACK_POLL_SECONDS", "1.0"))
DAILY_IP_CAP = int(os.environ.get("AGENT_DAILY_IP_CAP", "30"))
DAILY_GLOBAL_CAP = int(os.environ.get("AGENT_DAILY_GLOBAL_CAP", "100"))
QUOTA_ERROR_CODE = "provider_quota_exhausted"
QUOTA_MESSAGE = "Genie is resting, daily limit reached"
QUOTA_HINT = "Please try again tomorrow."
PROVIDER_UNAVAILABLE_MESSAGE = "Genie is having trouble right now. Please try again shortly."

DEFAULT_DEV_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]


def cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ORIGINS") or os.environ.get("FRONTEND_ORIGIN") or ""
    origins = [o.strip() for o in raw.split(",") if o.strip()]
    for dev in DEFAULT_DEV_ORIGINS:
        if dev not in origins:
            origins.append(dev)
    return origins


# --- checkpointer ----------------------------------------------------------

_checkpointer: Any | None = None
_checkpointer_cm: Any | None = None


def _checkpointer_url() -> str:
    return os.environ.get("AGENT_CHECKPOINTER_URL") or os.environ.get("DATABASE_URL") or ""


async def _ensure_checkpointer():
    global _checkpointer, _checkpointer_cm
    if _checkpointer is not None:
        return _checkpointer
    url = _checkpointer_url()
    if url.startswith(("postgres://", "postgresql://", "postgresql+psycopg://")):
        cm = postgres_checkpointer_async(url)
        _checkpointer = await cm.__aenter__()
        _checkpointer_cm = cm
        logger.info("agent checkpointer initialized backend=postgres")
    else:
        _checkpointer = make_memory_checkpointer()
        logger.info("agent checkpointer initialized backend=memory")
    return _checkpointer


async def _close_checkpointer() -> None:
    global _checkpointer, _checkpointer_cm
    if _checkpointer_cm is not None:
        try:
            await _checkpointer_cm.__aexit__(None, None, None)
        except Exception:
            pass
    _checkpointer = None
    _checkpointer_cm = None


@asynccontextmanager
async def agent_lifespan(app):
    await _ensure_checkpointer()
    try:
        yield
    finally:
        await _shutdown_all_runtimes()
        await _close_checkpointer()


# --- auth / limits ---------------------------------------------------------

_rate: dict[str, deque] = defaultdict(deque)
# shortcut: in-memory daily caps reset on restart and are per process;
# move to Postgres/Redis if the service ever runs multiple workers.
_daily_counts: dict = {"day": None, "global": 0, "ips": {}}
_active_turns = 0


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for") or ""
    if forwarded.strip():
        # Rightmost entry is appended by the nearest trusted proxy (Render);
        # earlier entries can be client-supplied.
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            return parts[-1]
    return request.client.host if request.client else "unknown"


def _today_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _check_daily_caps(ip: str) -> None:
    today = _today_utc()
    if _daily_counts.get("day") != today:
        _daily_counts.clear()
        _daily_counts.update({"day": today, "global": 0, "ips": {}})
    ip_count = int(_daily_counts["ips"].get(ip, 0))
    if ((DAILY_GLOBAL_CAP > 0 and _daily_counts["global"] >= DAILY_GLOBAL_CAP)
            or (DAILY_IP_CAP > 0 and ip_count >= DAILY_IP_CAP)):
        raise err(QUOTA_ERROR_CODE, QUOTA_MESSAGE, QUOTA_HINT)
    _daily_counts["global"] += 1
    _daily_counts["ips"][ip] = ip_count + 1


def _token_key(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _check_rate_limit(token: str) -> None:
    now = time.monotonic()
    q = _rate[_token_key(token)]
    while q and now - q[0] > RATE_WINDOW_SECONDS:
        q.popleft()
    if len(q) >= RATE_LIMIT:
        raise err("RATE_LIMITED", "Too many agent requests", "Retry shortly")
    q.append(now)


def _auth(request: Request) -> tuple[str, int, dict]:
    raw = request.headers.get("authorization")
    if not raw:
        raise err("AUTH_REQUIRED", "Authorization header required")
    parts = raw.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise err("AUTH_INVALID", "Use Authorization: Bearer <token>")
    token = parts[1].strip()
    db = SessionLocal()
    try:
        user = user_from_token(db, token)
        profile = {
            "diet": user.diet,
            "allergens": list(user.allergens or []),
            "city": user.city,
            "budget": user.default_budget,
            "address": user.address,
        }
        return token, user.id, profile
    finally:
        db.close()


def _validate_session_id(value: Any) -> str:
    if value is None:
        return "default"
    if not isinstance(value, str) or not value.strip() or len(value) > 64 or not re.fullmatch(r"[A-Za-z0-9_.:-]+", value):
        raise err("VALIDATION_ERROR", "invalid session_id", "Use 1-64 chars from [A-Za-z0-9_.:-]")
    return value


async def _read_json(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        raise err("VALIDATION_ERROR", "Invalid JSON body", "Send a valid JSON object")
    if not isinstance(body, dict):
        raise err("VALIDATION_ERROR", "JSON object required")
    return body


# --- session runtime / event log ------------------------------------------

class SessionRuntime:
    def __init__(self, user_id: int, session_id: str, thread_id: str):
        self.user_id = user_id
        self.session_id = session_id
        self.thread_id = thread_id
        self.events: list[dict] = []
        self.next_seq = 1
        self.current_task: asyncio.Task | None = None
        self.tracking_tasks: dict[str, asyncio.Task] = {}
        self.last_order_status: dict[str, str] = {}

    def emit(self, raw: dict) -> dict:
        event = dict(raw or {})
        etype = event.get("type") or "message"
        event["type"] = etype
        event["seq"] = self.next_seq
        self.next_seq += 1
        event["ts"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        if etype == "order_update" and event.get("order_id"):
            self.last_order_status[event["order_id"]] = event.get("status")
        self.events.append(event)
        return event

    def active_tasks(self) -> set[asyncio.Task]:
        tasks = set()
        if self.current_task is not None and not self.current_task.done():
            tasks.add(self.current_task)
        for task in list(self.tracking_tasks.values()):
            if not task.done():
                tasks.add(task)
        return tasks

    async def cancel_all(self) -> None:
        tasks = [t for t in self.active_tasks()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.current_task = None
        self.tracking_tasks.clear()


_runtimes: dict[str, SessionRuntime] = {}


def _get_runtime(user_id: int, session_id: str) -> SessionRuntime:
    key = f"{user_id}:{session_id}"
    runtime = _runtimes.get(key)
    if runtime is None:
        runtime = SessionRuntime(user_id, session_id, key)
        _runtimes[key] = runtime
    return runtime


async def _shutdown_all_runtimes() -> None:
    for runtime in list(_runtimes.values()):
        await runtime.cancel_all()
    _runtimes.clear()


# --- agent / MCP factories (monkeypatched in tests) ------------------------

def make_mcp(token: str):
    return StreamableHTTPMCPClient(token, url=MCP_URL)


def make_agent(token: str, checkpointer, event_sink=None):
    return Agent(
        build_default_llm(),
        make_mcp(token),
        checkpointer=checkpointer,
        event_sink=event_sink,
    )


# --- turn execution and live tracking --------------------------------------

def _is_checkpointer_error(exc: Exception) -> bool:
    text = f"{type(exc).__module__}.{type(exc).__name__} {exc}".lower()
    return any(k in text for k in (
        "checkpoint", "postgres", "psycopg", "neon", "database",
        "connection pool", "connection is closed",
    ))


def _is_retryable_checkpointer_error(exc: Exception) -> bool:
    if _is_checkpointer_error(exc):
        return True
    try:
        import psycopg
        if isinstance(exc, psycopg.OperationalError):
            return True
    except Exception:
        pass
    return False


async def _run_turn_task(runtime: SessionRuntime, token: str, user_id: int,
                         profile: dict, message: str) -> None:
    global _active_turns
    try:
        try:
            cp = await _ensure_checkpointer()
        except Exception:
            logger.exception("checkpointer init failed session=%s user=%s", runtime.session_id, user_id)
            runtime.emit({
                "type": "error", "code": "checkpointer_error",
                "message": "Session storage is temporarily unavailable.",
                "hint": "Try again shortly",
            })
            runtime.emit({"type": "token", "message_id": "msg_error", "delta": PROVIDER_FAILURE_MESSAGE})
            runtime.emit({"type": "token", "message_id": "msg_error", "delta": "", "done": True})
            return
        try:
            result = None
            for attempt in range(2):
                try:
                    agent = make_agent(token, cp, runtime.emit)
                    try:
                        result = await agent.run_turn(message, profile, thread_id=runtime.thread_id)
                    finally:
                        close = getattr(agent, "aclose", None)
                        if close is not None:
                            await close()
                    break
                except Exception as exc:
                    if attempt == 0 and _is_retryable_checkpointer_error(exc):
                        logger.warning(
                            "checkpointer connection error; resetting pool and retrying once "
                            "session=%s user=%s err=%s",
                            runtime.session_id, user_id, type(exc).__name__,
                        )
                        try:
                            await _close_checkpointer()
                            cp = await _ensure_checkpointer()
                        except Exception:
                            logger.exception(
                                "checkpointer reset failed session=%s user=%s",
                                runtime.session_id, user_id,
                            )
                        continue
                    code = "checkpointer_error" if _is_checkpointer_error(exc) else "agent_error"
                    logger.exception("agent turn failed session=%s user=%s code=%s", runtime.session_id, user_id, code)
                    runtime.emit({
                        "type": "error", "code": code,
                        "message": "Sorry, I couldn't complete that request.",
                        "hint": "Try again shortly",
                    })
                    runtime.emit({"type": "token", "message_id": "msg_error", "delta": PROVIDER_FAILURE_MESSAGE})
                    runtime.emit({"type": "token", "message_id": "msg_error", "delta": "", "done": True})
                    return
        except Exception as exc:
            code = "checkpointer_error" if _is_checkpointer_error(exc) else "agent_error"
            logger.exception("agent turn failed session=%s user=%s code=%s", runtime.session_id, user_id, code)
            runtime.emit({
                "type": "error", "code": code,
                "message": "Sorry, I couldn't complete that request.",
                "hint": "Try again shortly",
            })
            runtime.emit({"type": "token", "message_id": "msg_error", "delta": PROVIDER_FAILURE_MESSAGE})
            runtime.emit({"type": "token", "message_id": "msg_error", "delta": "", "done": True})
            return

        if result.error or result.error_code:
            code = result.error_code or result.error or "agent_error"
            logger.warning(
                "agent turn error session=%s user=%s code=%s error=%s",
                runtime.session_id, user_id, code, result.error,
            )
            if code == "provider_rate_limited":
                err_code, err_message, err_hint = QUOTA_ERROR_CODE, QUOTA_MESSAGE, QUOTA_HINT
                result.final_text = QUOTA_MESSAGE
            elif str(code).startswith("provider_"):
                err_code = "provider_unavailable"
                err_message = PROVIDER_UNAVAILABLE_MESSAGE
                err_hint = "Please try again in a moment."
            else:
                err_code = code
                err_message = "Sorry, I'm having trouble reaching the assistant service right now."
                err_hint = "Please try again in a moment."
            runtime.emit({
                "type": "error", "code": err_code,
                "message": err_message,
                "hint": err_hint,
            })
        turn = result.messages[0]["turn"] if result.messages else 0
        message_id = f"msg_{turn}"
        if result.final_text:
            runtime.emit({"type": "token", "message_id": message_id, "delta": result.final_text})
        runtime.emit({"type": "token", "message_id": message_id, "delta": "", "done": True})

        order_id = result.last_order_id
        if not order_id:
            for event in result.events:
                if event.get("type") == "order_update" and event.get("order_id"):
                    order_id = event["order_id"]
        if order_id and order_id not in runtime.tracking_tasks:
            task = asyncio.create_task(_track_order_loop(runtime, token, order_id))
            runtime.tracking_tasks[order_id] = task
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("agent turn failed session=%s user=%s", runtime.session_id, user_id)
        runtime.emit({
            "type": "error", "code": "agent_error",
            "message": "Sorry, I couldn't complete that request.", "hint": "Try again shortly",
        })
        runtime.emit({"type": "token", "message_id": "msg_error", "delta": PROVIDER_FAILURE_MESSAGE})
        runtime.emit({"type": "token", "message_id": "msg_error", "delta": "", "done": True})
    finally:
        _active_turns = max(0, _active_turns - 1)
        if runtime.current_task is asyncio.current_task():
            runtime.current_task = None


async def _track_order_loop(runtime: SessionRuntime, token: str, order_id: str) -> None:
    mcp = make_mcp(token)
    try:
        while True:
            try:
                result = await mcp.call_tool("track_order", {"order_id": order_id})
            except Exception:
                break
            status = result.get("status")
            previous = runtime.last_order_status.get(order_id)
            if status and status != previous:
                runtime.emit({
                    "type": "order_update",
                    "order_id": order_id,
                    "status": status,
                    "previous_status": previous,
                    "eta_minutes": result.get("eta_minutes"),
                    "eta_remaining_minutes": result.get("eta_remaining_minutes"),
                    "timeline": result.get("timeline"),
                    "items": [
                        {"dish_id": i.get("dish_id"), "name": i.get("name"), "qty": i.get("qty")}
                        for i in (result.get("items") or [])
                    ],
                    "total": result.get("total"),
                    "cancellable": status in ("PLACED", "ACCEPTED"),
                })
            if status in ("DELIVERED", "CANCELLED"):
                break
            await asyncio.sleep(max(TRACK_POLL_SECONDS, 0.01))
    except asyncio.CancelledError:
        raise
    finally:
        runtime.tracking_tasks.pop(order_id, None)


# --- SSE streaming ---------------------------------------------------------

def _sse(event: dict) -> str:
    return f"event: {event['type']}\ndata: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"


async def _stream_events(runtime: SessionRuntime, *, last_event_id: int = 0,
                         wait_for: set[asyncio.Task] | None = None):
    idx = 0
    while idx < len(runtime.events) and runtime.events[idx]["seq"] <= last_event_id:
        idx += 1
    while True:
        while idx < len(runtime.events):
            event = runtime.events[idx]
            idx += 1
            if event["seq"] <= last_event_id:
                continue
            yield _sse(event)
        if wait_for is None:
            break
        if all(task.done() for task in wait_for) and idx >= len(runtime.events):
            break
        await asyncio.sleep(0.02)


# --- router ----------------------------------------------------------------

router = APIRouter(prefix="/api/agent", tags=["agent"], lifespan=agent_lifespan)


@router.post("/chat")
async def chat(request: Request):
    global _active_turns
    token, user_id, profile = _auth(request)
    _check_rate_limit(token)
    body = await _read_json(request)
    message = body.get("message")
    if not isinstance(message, str) or not message.strip():
        raise err("VALIDATION_ERROR", "message is required", "Send {\"message\": \"...\"}")
    if len(message) > MAX_MESSAGE_CHARS:
        raise err("VALIDATION_ERROR", f"message too long (max {MAX_MESSAGE_CHARS} chars)")
    session_id = _validate_session_id(body.get("session_id"))
    if _active_turns >= MAX_CONCURRENT_STREAMS:
        raise err("RATE_LIMITED", "Too many concurrent agent streams", "Retry shortly")
    _check_daily_caps(_client_ip(request))
    runtime = _get_runtime(user_id, session_id)
    if runtime.current_task is not None and not runtime.current_task.done():
        raise err("RATE_LIMITED", "A turn is already running for this session", "Wait or reconnect")
    start_seq = runtime.events[-1]["seq"] if runtime.events else 0
    _active_turns += 1
    task = asyncio.create_task(_run_turn_task(runtime, token, user_id, profile, message))
    runtime.current_task = task
    return StreamingResponse(
        _stream_events(runtime, last_event_id=start_seq, wait_for={task}),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/stream")
async def stream(request: Request, session_id: str = "default", last_event_id: int = 0):
    token, user_id, profile = _auth(request)
    session_id = _validate_session_id(session_id)
    header_last = request.headers.get("last-event-id")
    if header_last and last_event_id == 0:
        try:
            last_event_id = int(header_last)
        except ValueError:
            last_event_id = 0
    key = f"{user_id}:{session_id}"
    runtime = _runtimes.get(key)
    if runtime is None:
        runtime = _get_runtime(user_id, session_id)
        cp = await _ensure_checkpointer()
        reader = Agent(None, None, checkpointer=cp)
        state = await reader.get_thread_state(runtime.thread_id)
        if state.get("cart"):
            runtime.emit({"type": "cart_update", "cart": state["cart"]})
    wait_for = runtime.active_tasks()
    return StreamingResponse(
        _stream_events(runtime, last_event_id=last_event_id, wait_for=wait_for),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/sessions/{session_id}")
async def get_session(session_id: str, request: Request):
    token, user_id, profile = _auth(request)
    session_id = _validate_session_id(session_id)
    cp = await _ensure_checkpointer()
    reader = Agent(None, None, checkpointer=cp)
    snap = await reader.get_thread_snapshot(f"{user_id}:{session_id}")
    values = snap["values"]
    runtime = _runtimes.get(f"{user_id}:{session_id}")
    return {
        "session_id": session_id,
        "cart": values.get("cart") or {},
        "pending_preview": values.get("pending"),
        "history_summary": values.get("summary") or "",
        "history": values.get("history") or [],
        "last_order_id": values.get("last_order_id"),
        "turn": values.get("next_turn", 0),
        "interrupted": "confirmation_node" in snap["next"],
        "last_event_seq": runtime.events[-1]["seq"] if runtime and runtime.events else 0,
        "metrics": values.get("metrics") or {},
    }


@router.delete("/sessions/{session_id}")
async def reset_session(session_id: str, request: Request):
    token, user_id, profile = _auth(request)
    session_id = _validate_session_id(session_id)
    thread_id = f"{user_id}:{session_id}"
    runtime = _runtimes.pop(thread_id, None)
    if runtime is not None:
        await runtime.cancel_all()
    cp = await _ensure_checkpointer()
    try:
        if hasattr(cp, "adelete_thread"):
            await cp.adelete_thread(thread_id)
        elif hasattr(cp, "delete_thread"):
            cp.delete_thread(thread_id)
    except Exception:
        pass
    return {"session_id": session_id, "reset": True}
