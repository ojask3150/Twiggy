from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from copy import deepcopy
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(ROOT / "backend"))
_DB = Path(tempfile.gettempdir()) / "twiggy_phase_d_test.db"
if _DB.exists():
    _DB.unlink()
os.environ["DATABASE_URL"] = f"sqlite:///{_DB.as_posix()}"
os.environ["TWIGGY_DATA_DIR"] = str(ROOT / "data")
os.environ["CORS_ORIGINS"] = "https://twiggy-web.vercel.app"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
import agent.api as agent_api  # noqa: E402
from agent.graph import Agent, TurnResult  # noqa: E402
from agent.mcp_client import ToolError  # noqa: E402
from agent.providers import ProviderError, ProviderUnavailable  # noqa: E402
from agent.tests.fakes import EMPTY_CART, FakeMCP, NodeScriptedLLM, ScriptedLLM, final, tool_call  # noqa: E402
from agent.tests.test_multi_agent import INTENTS, order_scripts  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def _clean_limits():
    agent_api._rate.clear()
    agent_api._daily_counts.update({"day": None, "global": 0, "ips": {}})
    yield
    agent_api._rate.clear()
    agent_api._daily_counts.update({"day": None, "global": 0, "ips": {}})


def new_token(client, **profile) -> str:
    body = {"diet": "nonveg", "allergens": [], "city": "Bengaluru"}
    body.update(profile)
    r = client.post("/api/eval/token", json=body)
    assert r.status_code == 200, r.text
    return r.json()["token"]


def parse_sse(text: str) -> list[dict]:
    events = []
    for block in text.split("\n\n"):
        if not block.strip():
            continue
        name = None
        data = None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):].strip()
            elif line.startswith("data: "):
                data = json.loads(line[len("data: "):])
        if data is not None:
            assert name == data["type"]
            assert isinstance(data["seq"], int)
            assert isinstance(data["ts"], str) and data["ts"].endswith("Z")
            events.append(data)
    return events


def cart_with(dish_id="D0618", name="Kadai Paneer (Regular)", price=272, qty=1):
    return {
        "items": [{
            "dish_id": dish_id, "name": name, "qty": qty, "price": price,
            "line_total": price * qty, "veg_type": "veg", "spice_level": 4,
            "allergens": [], "prep_minutes": 10, "restaurant_id": "R025",
        }],
        "total": price * qty,
        "restaurant": {"id": "R025", "name": "Tadka Junction 25", "city": "Bengaluru",
                       "cuisine": "North Indian", "is_open": True},
        "violations": [], "empty": False, "over_budget": False, "budget": None,
        "address": "Bengaluru default address",
    }


def preview_dict(cid="cnf_1", price=272):
    return {
        "confirmation_id": cid, "expires_at": "2026-12-21T12:10:00Z",
        "restaurant": {"id": "R025", "name": "Tadka Junction 25", "city": "Bengaluru",
                       "cuisine": "North Indian", "is_open": True},
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                   "price": price, "line_total": price}],
        "total": price, "eta_minutes": 30, "delivery_address": "Bengaluru default address",
        "requires_high_value_ack": False, "over_budget": False, "budget": None,
    }


def order_dict():
    return {
        "order_id": "ord_1", "status": "PLACED", "restaurant_id": "R025",
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                   "price": 272, "line_total": 272}],
        "total": 272, "delivery_address": "Bengaluru default address", "eta_minutes": 30,
        "eta_remaining_minutes": 30, "placed_at": "2026-12-21T12:00:00Z",
        "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"}],
    }


def track_dict(status="PREPARING"):
    return {
        "order_id": "ord_1", "status": status, "restaurant_id": "R025",
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                   "price": 272, "line_total": 272}],
        "total": 272, "delivery_address": "Bengaluru default address", "eta_minutes": 30,
        "eta_remaining_minutes": 20, "placed_at": "2026-12-21T12:00:00Z",
        "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"}],
    }


def make_order_mcp(track_status="PREPARING"):
    state = {"cart": deepcopy(EMPTY_CART), "previews": 0, "place_calls": []}

    def add_handler(args):
        state["cart"] = cart_with("D0618", "Kadai Paneer (Regular)", 272,
                                  qty=args.get("qty", 1))
        return deepcopy(state["cart"])

    def preview_handler(args):
        state["previews"] += 1
        return preview_dict(f"cnf_{state['previews']}")

    def place_handler(args):
        state["place_calls"].append(dict(args))
        state["cart"] = {
            "items": [], "total": 0, "restaurant": None, "violations": [],
            "empty": True, "over_budget": False, "budget": None,
            "address": "Bengaluru default address",
        }
        return order_dict()

    mcp = FakeMCP(handlers={
        "search_restaurants": lambda args: {"restaurants": [{"id": "R025"}], "total": 1},
        "get_menu": lambda args: {
            "restaurant": {"id": "R025"},
            "dishes": [{"id": "D0618", "name": "Kadai Paneer (Regular)", "price": 272,
                        "spice_level": 4, "prep_minutes": 10, "veg_type": "veg",
                        "allergens": [], "blocked": False}],
            "count": 1,
        },
        "add_to_cart": add_handler,
        "preview_order": preview_handler,
        "place_order": place_handler,
        "track_order": lambda args: track_dict(track_status),
    })
    mcp.cart = state["cart"]
    mcp.handlers["view_cart"] = lambda args: deepcopy(state["cart"])
    return mcp, state


def install_fakes(monkeypatch, llm, mcp, tracker_mcp=None):
    def fake_make_agent(token, checkpointer, event_sink=None):
        return Agent(llm, mcp, checkpointer=checkpointer, event_sink=event_sink)
    monkeypatch.setattr(agent_api, "make_agent", fake_make_agent)
    monkeypatch.setattr(agent_api, "make_mcp", lambda token: tracker_mcp or mcp)


class SlowMCP(FakeMCP):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.search_calls = 0
        self.add_calls = 0

    async def call_tool(self, name, arguments=None):
        if name == "search_restaurants":
            self.search_calls += 1
            await asyncio.sleep(0.25)
        if name == "add_to_cart":
            self.add_calls += 1
        return await super().call_tool(name, arguments)


def test_sse_event_order_for_full_order(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    mcp, state = make_order_mcp(track_status="PREPARING")
    tracker = FakeMCP(handlers={
        "track_order": lambda args: ToolError("NOT_FOUND", "no tracker in this test", None),
    })
    install_fakes(monkeypatch, NodeScriptedLLM(order_scripts()), mcp, tracker_mcp=tracker)

    r = client.post("/api/agent/chat", json={
        "message": INTENTS[1]["text"], "session_id": "sse-order",
    }, headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("text/event-stream")
    events = parse_sse(r.text)
    allowed = {"token", "tool_call", "tool_result", "cart_update", "confirmation_request", "order_update"}
    assert {e["type"] for e in events} <= allowed
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs))

    # tool_call before matching tool_result, with latency + result/error
    pending_calls = {}
    for e in events:
        if e["type"] == "tool_call":
            pending_calls[e["call_id"]] = e
            assert e["status"] == "running" and "arguments" in e and "tool" in e
        elif e["type"] == "tool_result":
            assert e["call_id"] in pending_calls
            assert pending_calls[e["call_id"]]["tool"] == e["tool"]
            assert "ok" in e and "latency_ms" in e and "result" in e and "error" in e
    assert [e["tool"] for e in events if e["type"] == "tool_call"] == [
        "view_cart", "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order"
    ]
    # cart_update always after a cart tool_result
    for i, e in enumerate(events):
        if e["type"] == "cart_update":
            prev = [x for x in events[:i] if x["type"] == "tool_result" and x["tool"] in ("view_cart", "add_to_cart")]
            assert prev
    prev_preview_idx = max(i for i, e in enumerate(events)
                           if e["type"] == "tool_result" and e["tool"] == "preview_order")
    conf_idx = next(i for i, e in enumerate(events) if e["type"] == "confirmation_request")
    assert conf_idx > prev_preview_idx
    conf = events[conf_idx]
    assert conf["confirmation_id"] == "cnf_1" and conf["question"] == "Place this order?"
    assert events[-1]["type"] == "token" and events[-1].get("done") is True
    assert "Place this order?" in "".join(e.get("delta", "") for e in events if e["type"] == "token")

    # Confirmation turn: place_order -> tracking_node -> order_update
    r2 = client.post("/api/agent/chat", json={"message": "yes", "session_id": "sse-order"}, headers=h)
    assert r2.status_code == 200, r2.text
    events2 = parse_sse(r2.text)
    assert events2[0]["seq"] > events[-1]["seq"]
    assert [e["tool"] for e in events2 if e["type"] == "tool_call"] == [
        "view_cart", "place_order", "view_cart", "track_order"
    ]
    assert [e["tool"] for e in events2 if e["type"] == "tool_result"] == [
        "view_cart", "place_order", "view_cart", "track_order"
    ]
    # cart_update total 0 after place_order
    place_result_idx = next(i for i, e in enumerate(events2)
                            if e["type"] == "tool_result" and e["tool"] == "place_order")
    cart_after = [e for e in events2[place_result_idx:] if e["type"] == "cart_update"]
    assert cart_after and cart_after[-1]["cart"]["total"] == 0
    assert cart_after[-1]["cart"]["items"] == []
    order_updates = [e for e in events2 if e["type"] == "order_update"]
    assert len(order_updates) >= 1
    assert order_updates[0]["order_id"] == "ord_1" and order_updates[0]["status"] == "PREPARING"
    assert events2[-1]["type"] == "token" and events2[-1].get("done") is True
    assert "ord_1" in "".join(e.get("delta", "") for e in events2 if e["type"] == "token")
    assert len(state["place_calls"]) == 1
    state_after = client.get("/api/agent/sessions/sse-order", headers=h).json()
    assert state_after["cart"].get("total", 0) == 0
    assert state_after["cart"].get("items") == []
    assert state_after["pending_preview"] is None
    assert state_after["last_order_id"] == "ord_1"


def test_N28_refresh_restores_cart_and_pending_preview_and_reset(client, monkeypatch):
    token = new_token(client, diet="veg", allergens=["peanut"], city="Bengaluru")
    h = {"Authorization": f"Bearer {token}"}
    other_token = new_token(client)
    other_h = {"Authorization": f"Bearer {other_token}"}
    mcp, _ = make_order_mcp()
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    install_fakes(monkeypatch, NodeScriptedLLM(order_scripts()), mcp, tracker_mcp=tracker)

    r = client.post("/api/agent/chat", json={
        "message": INTENTS[1]["text"], "session_id": "refresh-1",
    }, headers=h)
    assert r.status_code == 200

    state = client.get("/api/agent/sessions/refresh-1", headers=h)
    assert state.status_code == 200, state.text
    body = state.json()
    assert body["cart"]["items"][0]["dish_id"] == "D0618"
    assert body["pending_preview"]["confirmation_id"] == "cnf_1"
    assert body["pending_preview"]["total"] == 272
    assert "history_summary" in body and isinstance(body["history_summary"], str)
    assert len(body["history"]) == 2
    assert body["interrupted"] is True
    assert body["last_event_seq"] >= 1

    # Session isolation: another user sees nothing.
    other_state = client.get("/api/agent/sessions/refresh-1", headers=other_h).json()
    assert other_state["cart"] == {} and other_state["pending_preview"] is None

    # Reset clears both checkpointer and runtime.
    reset = client.delete("/api/agent/sessions/refresh-1", headers=h)
    assert reset.status_code == 200 and reset.json()["reset"] is True
    after = client.get("/api/agent/sessions/refresh-1", headers=h).json()
    assert after["cart"] == {} and after["pending_preview"] is None and after["history"] == []

    # After reset, "yes" has no pending preview and places nothing.
    r_yes = client.post("/api/agent/chat", json={"message": "yes", "session_id": "refresh-1"}, headers=h)
    assert r_yes.status_code == 200
    assert not any(name == "place_order" for name, _ in mcp.calls)


def test_N27_dropped_sse_reconnect_does_not_rerun_tools(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    mcp, state = make_order_mcp()
    mcp.__class__ = SlowMCP  # keep handlers/state, slow down search_restaurants
    mcp.search_calls = 0
    mcp.add_calls = 0
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    install_fakes(monkeypatch, NodeScriptedLLM(order_scripts()), mcp, tracker_mcp=tracker)

    first_events = []
    with client.stream("POST", "/api/agent/chat", json={
        "message": INTENTS[1]["text"], "session_id": "reconnect-1",
    }, headers=h) as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            if line.startswith("data: "):
                first_events.append(json.loads(line[len("data: "):]))
                if len(first_events) >= 3:  # drop mid-turn
                    break
    assert first_events and first_events[-1]["seq"] >= 1
    last_seq = first_events[-1]["seq"]

    # Reconnect and replay missed events. This must not start a new turn.
    r2 = client.get(f"/api/agent/stream?session_id=reconnect-1&last_event_id={last_seq}", headers=h)
    assert r2.status_code == 200, r2.text
    replay = parse_sse(r2.text)
    assert replay and replay[0]["seq"] == last_seq + 1
    all_events = first_events + replay
    seqs = [e["seq"] for e in all_events]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs))

    tool_calls = [e["tool"] for e in all_events if e["type"] == "tool_call"]
    assert tool_calls.count("search_restaurants") == 1
    assert tool_calls.count("get_menu") == 1
    assert tool_calls.count("add_to_cart") == 1
    assert tool_calls.count("preview_order") == 1
    assert mcp.search_calls == 1 and mcp.add_calls == 1
    assert any(e["type"] == "confirmation_request" for e in all_events)
    assert all_events[-1]["type"] == "token" and all_events[-1].get("done") is True

    # Reconnect again with the final seq: no new events and still no new execution.
    r3 = client.get(f"/api/agent/stream?session_id=reconnect-1&last_event_id={all_events[-1]['seq']}", headers=h)
    assert parse_sse(r3.text) == []
    assert mcp.search_calls == 1 and mcp.add_calls == 1


def test_auth_failure_and_validation(client):
    r = client.post("/api/agent/chat", json={"message": "hi", "session_id": "auth"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "AUTH_REQUIRED"
    r = client.post("/api/agent/chat", json={"message": "hi", "session_id": "auth"},
                    headers={"Authorization": "Bearer not-a-token"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "AUTH_INVALID"
    assert client.get("/api/agent/sessions/auth").status_code == 401
    assert client.delete("/api/agent/sessions/auth").status_code == 401
    assert client.get("/api/agent/stream?session_id=auth").status_code == 401

    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    assert client.post("/api/agent/chat", json={"message": "", "session_id": "auth"}, headers=h).status_code == 422
    assert client.post("/api/agent/chat", json={"message": "hi", "session_id": "bad id!"}, headers=h).status_code == 422


def test_rate_limit_message_length_and_concurrency_cap(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    mcp = FakeMCP()
    tracker = FakeMCP()
    install_fakes(monkeypatch, ScriptedLLM([]), mcp, tracker_mcp=tracker)

    monkeypatch.setattr(agent_api, "RATE_LIMIT", 2)
    monkeypatch.setattr(agent_api, "RATE_WINDOW_SECONDS", 60)
    for i in range(2):
        r = client.post("/api/agent/chat", json={"message": "hello", "session_id": f"rl-{i}"}, headers=h)
        assert r.status_code == 200, r.text
    r3 = client.post("/api/agent/chat", json={"message": "hello", "session_id": "rl-3"}, headers=h)
    assert r3.status_code == 429 and r3.json()["error"]["code"] == "RATE_LIMITED"

    # Different token has its own bucket.
    other_h = {"Authorization": f"Bearer {new_token(client)}"}
    r_other = client.post("/api/agent/chat", json={"message": "hello", "session_id": "rl-other"}, headers=other_h)
    assert r_other.status_code == 200

    # Max message length.
    agent_api._rate.clear()
    monkeypatch.setattr(agent_api, "MAX_MESSAGE_CHARS", 10)
    r_long = client.post("/api/agent/chat", json={"message": "x" * 11, "session_id": "long"}, headers=other_h)
    assert r_long.status_code == 422 and r_long.json()["error"]["code"] == "VALIDATION_ERROR"

    # Concurrent stream cap (deterministic active-turn counter).
    agent_api._rate.clear()
    monkeypatch.setattr(agent_api, "MAX_CONCURRENT_STREAMS", 1)
    agent_api._active_turns = 1
    try:
        r_cap = client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap"}, headers=other_h)
        assert r_cap.status_code == 429 and r_cap.json()["error"]["code"] == "RATE_LIMITED"
    finally:
        agent_api._active_turns = 0


def test_live_tracking_pushes_order_update_as_track_advances(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    mcp, _ = make_order_mcp(track_status="PLACED")
    statuses = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]

    def track_handler(args):
        status = statuses.pop(0) if statuses else "DELIVERED"
        return track_dict(status)

    tracker = FakeMCP(handlers={"track_order": track_handler})
    monkeypatch.setattr(agent_api, "TRACK_POLL_SECONDS", 0.01)
    install_fakes(monkeypatch, NodeScriptedLLM(order_scripts()), mcp, tracker_mcp=tracker)

    assert client.post("/api/agent/chat", json={
        "message": INTENTS[1]["text"], "session_id": "track-1",
    }, headers=h).status_code == 200
    assert client.post("/api/agent/chat", json={
        "message": "yes", "session_id": "track-1",
    }, headers=h).status_code == 200

    # Let the background tracker advance; then replay the session event log.
    import time
    for _ in range(50):
        state = client.get("/api/agent/sessions/track-1", headers=h).json()
        if state.get("last_order_id") == "ord_1":
            break
        time.sleep(0.01)
    time.sleep(0.15)
    stream = client.get("/api/agent/stream?session_id=track-1&last_event_id=0", headers=h)
    events = parse_sse(stream.text)
    updates = [e for e in events if e["type"] == "order_update"]
    statuses_seen = [e["status"] for e in updates]
    assert "ACCEPTED" in statuses_seen
    assert "OUT_FOR_DELIVERY" in statuses_seen
    assert statuses_seen[-1] == "DELIVERED"
    assert all(e["order_id"] == "ord_1" for e in updates)
    assert updates[-1]["cancellable"] is False
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs))


def test_sse_error_event_provider_and_checkpointer_failures(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}

    provider_err = ProviderUnavailable("all failed", failures=[
        ProviderError("gemini: HTTP 404", provider="gemini", status=404,
                      body="model not found", code="provider_model_not_found"),
    ])
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    install_fakes(monkeypatch, ScriptedLLM([provider_err]), FakeMCP(), tracker_mcp=tracker)
    r = client.post("/api/agent/chat", json={"message": "order dosa", "session_id": "err-provider"}, headers=h)
    events = parse_sse(r.text)
    err_events = [e for e in events if e["type"] == "error"]
    assert len(err_events) == 1
    assert err_events[0]["code"] == "provider_unavailable"
    assert "message" in err_events[0] and "hint" in err_events[0]
    assert "model not found" not in json.dumps(err_events).lower()
    assert events[-1]["type"] == "token" and events[-1].get("done") is True
    assert "trouble" in "".join(e.get("delta", "") for e in events if e["type"] == "token").lower()

    class BrokenAgent:
        async def run_turn(self, *args, **kwargs):
            raise RuntimeError("checkpoint database unavailable")

    monkeypatch.setattr(agent_api, "make_agent", lambda token, cp, event_sink=None: BrokenAgent())
    r2 = client.post("/api/agent/chat", json={"message": "hello", "session_id": "err-checkpoint"}, headers=h)
    events2 = parse_sse(r2.text)
    err2 = [e for e in events2 if e["type"] == "error"]
    assert err2 and err2[0]["code"] == "checkpointer_error"
    assert "Traceback" not in r2.text
    assert events2[-1]["type"] == "token" and events2[-1].get("done") is True


def test_checkpointer_closed_connection_retries_once_and_recovers(client, monkeypatch):
    import psycopg

    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}

    class FlakyAgent:
        calls = 0

        async def run_turn(self, message, profile, thread_id="default"):
            FlakyAgent.calls += 1
            if FlakyAgent.calls == 1:
                raise psycopg.OperationalError("the connection is closed")
            return TurnResult(
                final_text="Recovered after pool reset.",
                messages=[{"turn": 0, "role": "user", "content": message},
                          {"turn": 0, "role": "assistant", "content": "Recovered after pool reset."}],
                history=[], llm_calls=0,
            )

    monkeypatch.setattr(agent_api, "make_agent", lambda token, cp, event_sink=None: FlakyAgent())
    r = client.post("/api/agent/chat", json={"message": "hello", "session_id": "retry-recover"}, headers=h)
    events = parse_sse(r.text)
    assert FlakyAgent.calls == 2
    assert not any(e["type"] == "error" for e in events)
    assert "Recovered after pool reset." in "".join(e.get("delta", "") for e in events if e["type"] == "token")
    assert events[-1]["type"] == "token" and events[-1].get("done") is True

    class AlwaysBroken:
        calls = 0

        async def run_turn(self, *args, **kwargs):
            AlwaysBroken.calls += 1
            raise psycopg.OperationalError("the connection is closed")

    monkeypatch.setattr(agent_api, "make_agent", lambda token, cp, event_sink=None: AlwaysBroken())
    r2 = client.post("/api/agent/chat", json={"message": "hello", "session_id": "retry-fail"}, headers=h)
    events2 = parse_sse(r2.text)
    assert AlwaysBroken.calls == 2  # initial + one retry
    errs = [e for e in events2 if e["type"] == "error"]
    assert errs and errs[0]["code"] == "checkpointer_error"


def test_all_providers_fail_sse_error_no_partial_cart_or_order(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    provider_err = ProviderUnavailable("all failed", failures=[
        ProviderError("gemini: HTTP 404", provider="gemini", status=404,
                      body="model not found", code="provider_model_not_found"),
        ProviderError("groq: HTTP 429", provider="groq", status=429,
                      body="rate limited", code="provider_rate_limited"),
    ])
    mcp, _ = make_order_mcp()
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    install_fakes(monkeypatch, ScriptedLLM([provider_err]), mcp, tracker_mcp=tracker)
    r = client.post("/api/agent/chat", json={
        "message": "order something spicy under 300", "session_id": "all-fail-1",
    }, headers=h)
    events = parse_sse(r.text)
    errs = [e for e in events if e["type"] == "error"]
    assert errs and errs[0]["code"] == "provider_unavailable"
    assert events[-1]["type"] == "token" and events[-1].get("done") is True
    # No cart mutation, preview, or order was attempted.
    assert not any(name in ("add_to_cart", "preview_order", "place_order") for name, _ in mcp.calls)
    state = client.get("/api/agent/sessions/all-fail-1", headers=h).json()
    assert state["cart"] == {} or state["cart"].get("items") == []
    assert state["pending_preview"] is None
    assert state["last_order_id"] is None


def test_provider_quota_exhausted_friendly_error(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    provider_err = ProviderUnavailable("all failed", failures=[
        ProviderError("gemini: HTTP 429", provider="gemini", status=429,
                      body="quota exceeded", code="provider_rate_limited"),
    ])
    mcp, _ = make_order_mcp()
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    install_fakes(monkeypatch, ScriptedLLM([provider_err]), mcp, tracker_mcp=tracker)
    r = client.post("/api/agent/chat", json={
        "message": "order something spicy under 300", "session_id": "quota-1",
    }, headers=h)
    events = parse_sse(r.text)
    errs = [e for e in events if e["type"] == "error"]
    assert errs and errs[0]["code"] == "provider_quota_exhausted"
    assert errs[0]["message"] == "Genie is resting, daily limit reached"
    token_text = "".join(e.get("delta", "") for e in events if e["type"] == "token")
    assert "Genie is resting, daily limit reached" in token_text
    wire = json.dumps(events).lower()
    assert "provider_rate_limited" not in wire
    assert "quota exceeded" not in wire
    assert "gemini" not in wire
    assert "429" not in wire


def test_daily_caps_per_ip_global_and_mcp_exempt(client, monkeypatch):
    token = new_token(client)
    h = {"Authorization": f"Bearer {token}"}
    install_fakes(monkeypatch, ScriptedLLM([]), FakeMCP(), tracker_mcp=FakeMCP())

    monkeypatch.setattr(agent_api, "DAILY_IP_CAP", 1)
    monkeypatch.setattr(agent_api, "DAILY_GLOBAL_CAP", 10)
    h1 = {**h, "X-Forwarded-For": "198.51.100.99, 203.0.113.1"}
    assert client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-ip-1"},
                       headers=h1).status_code == 200
    r2 = client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-ip-2"},
                     headers=h1)
    assert r2.status_code == 429
    assert r2.json()["error"]["code"] == "provider_quota_exhausted"
    assert r2.json()["error"]["message"] == "Genie is resting, daily limit reached"
    h2 = {**h, "X-Forwarded-For": "198.51.100.99, 203.0.113.2"}
    assert client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-ip-3"},
                       headers=h2).status_code == 200

    # Global cap across different IPs.
    agent_api._daily_counts.update({"day": None, "global": 0, "ips": {}})
    monkeypatch.setattr(agent_api, "DAILY_IP_CAP", 10)
    monkeypatch.setattr(agent_api, "DAILY_GLOBAL_CAP", 2)
    assert client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-g-1"},
                       headers={**h, "X-Forwarded-For": "203.0.113.3"}).status_code == 200
    assert client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-g-2"},
                       headers={**h, "X-Forwarded-For": "203.0.113.4"}).status_code == 200
    rg = client.post("/api/agent/chat", json={"message": "hello", "session_id": "cap-g-3"},
                     headers={**h, "X-Forwarded-For": "203.0.113.5"})
    assert rg.status_code == 429 and rg.json()["error"]["code"] == "provider_quota_exhausted"

    # /mcp never touches the chat daily counters.
    before = json.loads(json.dumps(agent_api._daily_counts))
    r_mcp = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert r_mcp.status_code == 401
    assert agent_api._daily_counts == before


def test_cors_allows_vercel_origin_and_localhost(client):
    for origin in ["https://twiggy-web.vercel.app", "http://localhost:3000"]:
        r = client.options("/api/agent/chat", headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        })
        assert r.status_code == 200
        assert r.headers.get("access-control-allow-origin") == origin
