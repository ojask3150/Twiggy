"""LangGraph tool-calling loop for Genie."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph

from .config import MAX_HISTORY_TURNS
from .mcp_client import ToolError
from .prompts import build_system_prompt, to_llm_messages, trim_history
from .providers import MalformedToolCall, validate_message
from .trace import TraceRecorder

PROVIDER_FAILURE_MESSAGE = (
    "Sorry, I'm having trouble reaching the assistant service right now. "
    "Please try again in a moment."
)
MALFORMED_MESSAGE = (
    "Sorry, I couldn't process that request because the assistant returned an invalid tool call. "
    "Please try again."
)


class AgentState(TypedDict, total=False):
    # inputs
    user_message: str
    profile: dict
    history: list[dict]
    summary: str
    turn: int
    pending: dict | None
    # runtime
    base_history: list[dict]
    cart: dict
    llm_messages: list[dict]
    tools: list[dict]
    trace: list[dict]
    pending_tool_calls: list[dict]
    llm_retries: int
    llm_calls: int
    retry_requested: bool
    final_text: str
    error: str | None


@dataclass
class TurnResult:
    final_text: str
    trace: list[dict] = field(default_factory=list)
    messages: list[dict] = field(default_factory=list)
    history: list[dict] = field(default_factory=list)
    summary: str = ""
    cart: dict | None = None
    error: str | None = None
    llm_calls: int = 0
    pending: dict | None = None


class Agent:
    """Stateful-per-session agent; call run_turn for each user message."""

    def __init__(self, llm: Any, mcp: Any, *, max_history_turns: int = MAX_HISTORY_TURNS):
        self.llm = llm
        self.mcp = mcp
        self.max_history_turns = max_history_turns
        self._graph = self._build_graph()

    def _build_graph(self):
        graph = StateGraph(AgentState)
        graph.add_node("prepare", self._prepare)
        graph.add_node("llm", self._llm_node)
        graph.add_node("tools", self._tools_node)
        graph.add_edge(START, "prepare")
        graph.add_edge("prepare", "llm")
        graph.add_conditional_edges("llm", self._after_llm, {"tools": "tools", "llm": "llm", END: END})
        graph.add_edge("tools", "llm")
        return graph.compile()

    async def _prepare(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        trace = list(state.get("trace") or [])
        recorder = TraceRecorder(turn=turn, entries=trace)

        # Fresh cart snapshot every turn, through MCP only.
        cart: dict = {}
        started = time.perf_counter()
        try:
            cart_result = await self.mcp.call_tool("view_cart", {})
            latency_ms = int((time.perf_counter() - started) * 1000)
            recorder.record(
                "view_cart", {}, result=cart_result if isinstance(cart_result, dict) else {},
                ok=True, latency_ms=latency_ms, call_id=f"call_view_cart_{turn}",
            )
            if isinstance(cart_result, dict):
                cart = cart_result
        except ToolError as exc:
            latency_ms = int((time.perf_counter() - started) * 1000)
            recorder.record(
                "view_cart", {}, error=exc.to_dict(), ok=False,
                latency_ms=latency_ms, call_id=f"call_view_cart_{turn}",
            )
            cart = {"error": exc.to_dict()}
        except Exception as exc:
            latency_ms = int((time.perf_counter() - started) * 1000)
            recorder.record(
                "view_cart", {},
                error={"code": "TOOL_ERROR", "message": str(exc) or "view_cart failed", "hint": None},
                ok=False, latency_ms=latency_ms, call_id=f"call_view_cart_{turn}",
            )
            cart = {"error": {"code": "TOOL_ERROR", "message": str(exc) or "view_cart failed"}}

        try:
            tools = await self.mcp.list_tools()
        except Exception:
            tools = []

        summary, kept = trim_history(
            state.get("history") or [], state.get("summary") or "", self.max_history_turns
        )
        system_prompt = build_system_prompt(state.get("profile") or {}, cart, summary)
        llm_messages = [{"role": "system", "content": system_prompt}]
        llm_messages.extend(to_llm_messages(kept))
        llm_messages.append({"role": "user", "content": state.get("user_message") or ""})

        return {
            "base_history": kept,
            "summary": summary,
            "cart": cart,
            "tools": tools,
            "trace": recorder.entries,
            "llm_messages": llm_messages,
            "pending_tool_calls": [],
            "llm_retries": state.get("llm_retries", 0),
            "llm_calls": state.get("llm_calls", 0),
            "retry_requested": False,
            "final_text": "",
            "error": None,
        }

    async def _llm_node(self, state: AgentState) -> dict:
        llm_messages = list(state.get("llm_messages") or [])
        llm_calls = state.get("llm_calls", 0) + 1
        try:
            message = await self.llm.chat(llm_messages, state.get("tools") or [])
        except Exception:
            return {
                "llm_calls": llm_calls,
                "final_text": PROVIDER_FAILURE_MESSAGE,
                "error": "provider_unavailable",
                "pending_tool_calls": [],
                "retry_requested": False,
            }
        if not isinstance(message, dict):
            return {
                "llm_calls": llm_calls,
                "final_text": MALFORMED_MESSAGE,
                "error": "malformed_tool_call",
                "pending_tool_calls": [],
                "retry_requested": False,
            }
        try:
            parsed = validate_message(message)
        except MalformedToolCall as exc:
            if state.get("llm_retries", 0) == 0:
                llm_messages.append({"role": "assistant", "content": str(message.get("content") or "")})
                llm_messages.append({
                    "role": "user",
                    "content": (
                        "Your previous tool call had invalid JSON arguments: "
                        f"{exc}. Retry once with valid JSON object arguments."
                    ),
                })
                return {
                    "llm_calls": llm_calls,
                    "llm_messages": llm_messages,
                    "llm_retries": 1,
                    "retry_requested": True,
                    "pending_tool_calls": [],
                }
            return {
                "llm_calls": llm_calls,
                "final_text": MALFORMED_MESSAGE,
                "error": "malformed_tool_call",
                "pending_tool_calls": [],
                "retry_requested": False,
            }

        if not parsed:
            final_text = (message.get("content") or "").strip()
            if not final_text:
                final_text = "I'm sorry, I didn't get a response. Please try again."
            return {
                "llm_calls": llm_calls,
                "final_text": final_text,
                "error": None,
                "pending_tool_calls": [],
                "retry_requested": False,
            }

        assistant_msg = {
            "role": "assistant",
            "content": message.get("content"),
            "tool_calls": [
                {
                    "id": p["id"],
                    "type": "function",
                    "function": {"name": p["name"], "arguments": json.dumps(p["arguments"])},
                }
                for p in parsed
            ],
        }
        llm_messages.append(assistant_msg)
        return {
            "llm_calls": llm_calls,
            "llm_messages": llm_messages,
            "pending_tool_calls": parsed,
            "retry_requested": False,
            "error": None,
        }

    def _after_llm(self, state: AgentState) -> str:
        if state.get("error"):
            return END
        if state.get("pending_tool_calls"):
            return "tools"
        if state.get("retry_requested"):
            return "llm"
        return END

    async def _tools_node(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        pending = state.get("pending_tool_calls") or []
        llm_messages = list(state.get("llm_messages") or [])
        recorder = TraceRecorder(turn=turn, entries=list(state.get("trace") or []))
        cart = state.get("cart") or {}

        for call in pending:
            name = call["name"]
            arguments = call["arguments"]
            started = time.perf_counter()
            ok = True
            result = None
            error = None
            try:
                result = await self.mcp.call_tool(name, arguments)
                if not isinstance(result, dict):
                    result = {"value": result}
            except ToolError as exc:
                ok = False
                error = exc.to_dict()
            except Exception as exc:
                ok = False
                error = {"code": "TOOL_ERROR", "message": str(exc) or "tool call failed", "hint": None}
            latency_ms = int((time.perf_counter() - started) * 1000)
            recorder.record(
                name, arguments,
                result=result if ok else None,
                error=None if ok else error,
                ok=ok, latency_ms=latency_ms, call_id=call["id"],
            )
            content = result if ok else {"error": error}
            llm_messages.append({
                "role": "tool",
                "tool_call_id": call["id"],
                "name": name,
                "content": json.dumps(content, ensure_ascii=False),
            })
            if ok and name in ("view_cart", "add_to_cart", "preview_order") and isinstance(result, dict) and "items" in result:
                cart = result

        return {
            "llm_messages": llm_messages,
            "trace": recorder.entries,
            "cart": cart,
            "pending_tool_calls": [],
        }

    async def run_turn(
        self,
        user_message: str,
        profile: dict | None = None,
        *,
        history: list[dict] | None = None,
        summary: str = "",
        turn: int | None = None,
        pending: dict | None = None,
    ) -> TurnResult:
        history = list(history or [])
        if turn is None:
            turn = max((m.get("turn", -1) for m in history), default=-1) + 1
        initial: AgentState = {
            "user_message": user_message,
            "profile": profile or {},
            "history": history,
            "summary": summary or "",
            "turn": turn,
            "pending": pending,
            "trace": [],
            "llm_retries": 0,
            "llm_calls": 0,
        }
        final_state = await self._graph.ainvoke(initial)
        final_text = final_state.get("final_text") or "I'm sorry, I didn't get a response. Please try again."
        user_msg = {"turn": turn, "role": "user", "content": user_message}
        assistant_msg = {"turn": turn, "role": "assistant", "content": final_text}
        base_history = final_state.get("base_history") or []
        return TurnResult(
            final_text=final_text,
            trace=list(final_state.get("trace") or []),
            messages=[user_msg, assistant_msg],
            history=base_history + [user_msg, assistant_msg],
            summary=final_state.get("summary") or "",
            cart=final_state.get("cart"),
            error=final_state.get("error"),
            llm_calls=final_state.get("llm_calls", 0),
            pending=final_state.get("pending"),
        )
