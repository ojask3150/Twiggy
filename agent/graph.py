"""Multi-agent LangGraph for Genie (Phase B refactor).

Nodes:
  router -> (clarifier | search_agent | cart_agent | confirmation_node | tracking_node | END)
  search_agent -> cart_agent (when a dish_id is selected) | END
  cart_agent -> verifier (when cart mutated) | END
  verifier -> preview_node (clean) | END
  preview_node -> confirmation_node (interrupt gate) | END
  confirmation_node -> order_node (affirmative resume) | cart_agent (edit) | verifier (stale) | END
  order_node -> tracking_node -> END
"""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from .checkpoint import make_memory_checkpointer
from .config import LLM_HISTORY_MESSAGES, MAX_AGENT_STEPS, MAX_HISTORY_TURNS
from .mcp_client import ToolError
from .prompts import (
    build_system_prompt,
    compact_tool_result,
    estimate_prompt_tokens,
    to_llm_messages,
    trim_history,
)
from .providers import MalformedToolCall, ProviderError, validate_message
from .routing import classify_regex, is_affirmative, other_reply, parse_text_budget
from .trace import TraceRecorder

logger = logging.getLogger("twiggy.agent.graph")

PROVIDER_FAILURE_MESSAGE = (
    "Sorry, I'm having trouble reaching the assistant service right now. "
    "Please try again in a moment."
)
MALFORMED_MESSAGE = (
    "Sorry, I couldn't process that request because the assistant returned an invalid tool call. "
    "Please try again."
)
DISH_ID_RE = re.compile(r"\bD\d{4}\b")
REST_ID_RE = re.compile(r"\bR\d{3}\b")
REST_ID_VALID_RE = re.compile(r"^R\d{3}$")
DISH_ID_VALID_RE = re.compile(r"^D\d{4}$")
ORDER_ID_RE = re.compile(r"\bord_[A-Za-z0-9_-]+\b")


def _ids_in(text: str, rx: re.Pattern) -> set[str]:
    return set(rx.findall(text or ""))


def _validate_tool_args(name: str, args: dict, node_name: str,
                        seen_restaurants: set[str], seen_dishes: set[str]):
    if name == "get_menu" and node_name in ("search_agent", "cart_agent"):
        rid = args.get("restaurant_id")
        if not isinstance(rid, str) or not REST_ID_VALID_RE.fullmatch(rid) or rid not in seen_restaurants:
            return {
                "code": "VALIDATION_ERROR",
                "message": f"restaurant_id {rid!r} was not returned by search_restaurants in this turn",
                "hint": "Call search_restaurants first and pass one of its restaurant ids (R###, e.g. R001).",
            }
    if name == "add_to_cart" and node_name == "cart_agent":
        did = args.get("dish_id")
        if not isinstance(did, str) or not DISH_ID_VALID_RE.fullmatch(did) or did not in seen_dishes:
            return {
                "code": "VALIDATION_ERROR",
                "message": f"dish_id {did!r} was not shown in this turn's search/get_menu results",
                "hint": "Use a dish_id (D####) returned by get_menu or search_restaurants.",
            }
    return None


def _cuisine_from_text(text: str) -> str | None:
    t = (text or "").lower()
    for key, value in (
        ("biryani", "Biryani"), ("chinese", "Chinese"), ("dessert", "Desserts"),
        ("mithai", "Desserts"), ("meetha", "Desserts"), ("healthy", "Healthy"),
        ("seafood", "Seafood"), ("south indian", "South Indian"),
        ("north indian", "North Indian"), ("street food", "Street Food"),
    ):
        if key in t:
            return value
    return None


def _fallback_search_args(args: dict) -> dict | None:
    args = dict(args or {})
    if args.get("query"):
        cuisine = _cuisine_from_text(str(args.get("query")))
        if cuisine and not args.get("cuisine"):
            alt = {"cuisine": cuisine}
            if args.get("city") is not None:
                alt["city"] = args["city"]
            return alt if alt != args else None
        alt = {k: v for k, v in args.items() if k != "query"}
        return alt if alt != args else None
    if args.get("cuisine"):
        alt = {"cuisine": args["cuisine"]}
        if args.get("city") is not None:
            alt["city"] = args["city"]
        return alt if alt != args else None
    return None


_ABSENT_CUISINE_RE = re.compile(
    r"^(?P<city>.+?) has no (?P<cuisine>.+?) restaurants\. "
    r"Cuisines available in (?P=city): (?P<cuisines>.+?)\.(?: Try one of these or change city\.)?$"
)


def _absent_cuisine_reply(result) -> str | None:
    if not isinstance(result, dict) or result.get("total") != 0:
        return None
    m = _ABSENT_CUISINE_RE.match(str(result.get("hint") or "").strip())
    if not m:
        return None
    city, cuisine, cuisines = m.group("city"), m.group("cuisine"), m.group("cuisines")
    return (
        f"{city} has no {cuisine} restaurants. Cuisines available in {city}: {cuisines}. "
        "Would you like to try one of these cuisines instead?"
    )


def _max_steps_fallback(entries: list[dict]) -> str:
    found: list[str] = []
    for e in reversed(entries or []):
        if not e.get("ok"):
            continue
        result = e.get("result") if isinstance(e.get("result"), dict) else {}
        if e.get("tool") == "search_restaurants":
            for r in result.get("restaurants") or []:
                if isinstance(r, dict) and r.get("name"):
                    found.append(f"{r['name']} ({r.get('cuisine', 'restaurant')})")
            if found:
                break
        if e.get("tool") == "get_menu":
            dishes = [d.get("name") for d in result.get("dishes") or []
                      if isinstance(d, dict) and not d.get("blocked") and d.get("name")]
            if dishes:
                rname = (result.get("restaurant") or {}).get("name") or "a restaurant"
                found.extend(dishes[:3])
                found = [f"{rname}: {', '.join(found)}"]
                break
    if found:
        return (
            f"I couldn't finish that request within the step limit. I found {', '.join(found[:3])}. "
            "Which one would you like me to order?"
        )
    return (
        "I couldn't finish that request within the step limit. "
        "Could you tell me a specific cuisine or dish you would like?"
    )


def _filter_menu_result(result: dict, args: dict) -> dict:
    dishes = list(result.get("dishes") or [])
    if args.get("max_price") is not None:
        dishes = [d for d in dishes if d.get("price") is not None and d["price"] <= args["max_price"]]
    if args.get("spice_max") is not None:
        dishes = [d for d in dishes
                  if d.get("spice_level") is not None and d["spice_level"] <= args["spice_max"]]
    if args.get("veg_only"):
        dishes = [d for d in dishes if d.get("veg_type") == "veg"]
    if args.get("query"):
        qn = str(args["query"]).strip().lower()
        dishes = [d for d in dishes if qn in str(d.get("name", "")).lower()]
    out = dict(result)
    out["dishes"] = dishes
    out["count"] = len(dishes)
    return out


def _collect_seen_ids(name: str, result, seen_restaurants: set[str], seen_dishes: set[str]) -> None:
    if not isinstance(result, dict):
        return
    if name in ("search_restaurants", "get_menu"):
        restos = list(result.get("restaurants") or [])
        if isinstance(result.get("restaurant"), dict):
            restos.append(result["restaurant"])
        for r in restos:
            if not isinstance(r, dict):
                continue
            if r.get("id"):
                seen_restaurants.add(r["id"])
            for d in r.get("sample_matching_dishes") or []:
                if isinstance(d, dict) and d.get("id"):
                    seen_dishes.add(d["id"])
        for d in result.get("dishes") or []:
            if isinstance(d, dict) and d.get("id"):
                seen_dishes.add(d["id"])
    elif name in ("view_cart", "add_to_cart", "preview_order", "place_order"):
        r = result.get("restaurant")
        if isinstance(r, dict) and r.get("id"):
            seen_restaurants.add(r["id"])
        for it in result.get("items") or []:
            if isinstance(it, dict) and it.get("dish_id"):
                seen_dishes.add(it["dish_id"])

NODE_TOOLS: dict[str, frozenset[str]] = {
    "router": frozenset(),
    "clarifier": frozenset(),
    "search_agent": frozenset({"search_restaurants", "get_menu"}),
    "cart_agent": frozenset({"add_to_cart", "view_cart", "get_menu"}),
    "verifier": frozenset({"view_cart"}),
    "preview_node": frozenset({"preview_order"}),
    "confirmation_node": frozenset(),
    "order_node": frozenset({"place_order"}),
    "tracking_node": frozenset({"track_order"}),
}


class AgentState(TypedDict, total=False):
    # per-turn inputs
    user_message: str
    profile: dict
    history: list[dict]
    base_history: list[dict]
    summary: str
    turn: int
    next_turn: int
    pending: dict | None
    # runtime
    cart: dict
    trace: list[dict]
    llm_calls: int
    error: str | None
    error_code: str | None
    final_text: str
    route: str | None
    affirmative: bool
    needs_clarification: bool
    search_summary: str
    agent_texts: list[str]
    cart_mutated: bool
    verification_ok: bool
    preview: dict
    confirmed: bool
    order_result: dict
    last_order_id: str | None
    last_order_status: str | None
    last_tool_calls: list[dict]
    seen_restaurant_ids: list[str]
    seen_dish_ids: list[str]
    text_budget: int | None
    budget_repair_message: str | None
    budget_repair_attempts: int
    budget_repair_pending: bool
    metrics: dict
    events: list[dict]


@dataclass
class TurnResult:
    final_text: str
    trace: list[dict] = field(default_factory=list)
    messages: list[dict] = field(default_factory=list)
    history: list[dict] = field(default_factory=list)
    summary: str = ""
    cart: dict | None = None
    error: str | None = None
    error_code: str | None = None
    llm_calls: int = 0
    metrics: dict = field(default_factory=dict)
    pending: dict | None = None
    events: list[dict] = field(default_factory=list)
    interrupted: bool = False
    route: str | None = None
    last_order_id: str | None = None


def _assistant_tool_calls(parsed: list[dict]) -> list[dict]:
    """Preserve raw tool_call objects (incl. Gemini extra_content/thought_signature)."""
    out = []
    for p in parsed:
        raw = p.get("raw")
        tc = copy.deepcopy(raw) if isinstance(raw, dict) else {}
        if not tc.get("id"):
            tc["id"] = p["id"]
        if not tc.get("type"):
            tc["type"] = "function"
        fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
        if not fn.get("name"):
            fn["name"] = p["name"]
        if "arguments" not in fn:
            fn["arguments"] = json.dumps(p["arguments"])
        elif not isinstance(fn["arguments"], str):
            fn["arguments"] = json.dumps(fn["arguments"])
        tc["function"] = fn
        out.append(tc)
    return out


def _error_code(exc: Exception) -> str:
    if isinstance(exc, ProviderError):
        return getattr(exc, "safe_code", None) or "provider_error"
    return "provider_error"


def _cart_hash(cart: dict | None) -> str:
    cart = cart or {}
    items = sorted(
        (it.get("dish_id"), it.get("qty"), it.get("price"))
        for it in (cart.get("items") or [])
    )
    restaurant = cart.get("restaurant") or {}
    payload = {
        "restaurant": restaurant.get("id") if isinstance(restaurant, dict) else restaurant,
        "items": items,
        "address": cart.get("address"),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()[:16]


def _format_preview(p: dict) -> str:
    r = p.get("restaurant") or {}
    lines = [f"Preview from {r.get('name')} ({r.get('id')}, {r.get('city')}):"]
    for it in p.get("items") or []:
        lines.append(
            f"- {it.get('name')} [{it.get('dish_id')}] x{it.get('qty')} = Rs {it.get('line_total')}"
        )
    lines.append(
        f"Total: Rs {p.get('total')}. ETA: {p.get('eta_minutes')} min. "
        f"Deliver to: {p.get('delivery_address')}."
    )
    total = p.get("total") or 0
    budget = p.get("budget")
    if p.get("requires_high_value_ack") or total > 2000:
        lines.append("Total is above Rs 2000 and needs an extra confirmation.")
    if p.get("over_budget") or (budget is not None and total > budget):
        lines.append(f"This is over your budget of Rs {budget} and needs explicit acknowledgement.")
    lines.append("Place this order?")
    return "\n".join(lines)


class Agent:
    """LangGraph multi-agent Genie. State persists through a checkpointer per thread_id."""

    def __init__(
        self,
        llm: Any,
        mcp: Any,
        *,
        checkpointer: Any | None = None,
        max_history_turns: int = MAX_HISTORY_TURNS,
        max_agent_steps: int = MAX_AGENT_STEPS,
        event_sink: Any | None = None,
    ):
        self.llm = llm
        self.mcp = mcp
        self.max_history_turns = max_history_turns
        self.max_agent_steps = max_agent_steps
        self._event_sink = event_sink
        self.checkpointer = checkpointer if checkpointer is not None else make_memory_checkpointer()
        self._graph = self._build_graph()

    def _build_graph(self):
        graph = StateGraph(AgentState)
        graph.add_node("router", self._router_node)
        graph.add_node("clarifier", self._clarifier_node)
        graph.add_node("search_agent", self._search_agent_node)
        graph.add_node("cart_agent", self._cart_agent_node)
        graph.add_node("verifier", self._verifier_node)
        graph.add_node("preview_node", self._preview_node)
        graph.add_node("confirmation_node", self._confirmation_node)
        graph.add_node("order_node", self._order_node)
        graph.add_node("tracking_node", self._tracking_node)

        graph.add_edge(START, "router")
        graph.add_conditional_edges("router", self._after_router, {
            "clarifier": "clarifier",
            "search_agent": "search_agent",
            "cart_agent": "cart_agent",
            "confirmation_node": "confirmation_node",
            "tracking_node": "tracking_node",
            END: END,
        })
        graph.add_edge("clarifier", END)
        graph.add_conditional_edges("search_agent", self._after_search, {
            "cart_agent": "cart_agent", END: END,
        })
        graph.add_conditional_edges("cart_agent", self._after_cart, {
            "verifier": "verifier", END: END,
        })
        graph.add_conditional_edges("verifier", self._after_verifier, {
            "preview_node": "preview_node", "cart_agent": "cart_agent", END: END,
        })
        graph.add_conditional_edges("preview_node", self._after_preview, {
            "confirmation_node": "confirmation_node", END: END,
        })
        graph.add_conditional_edges("confirmation_node", self._after_confirmation, {
            "order_node": "order_node",
            "cart_agent": "cart_agent",
            "verifier": "verifier",
            END: END,
        })
        graph.add_conditional_edges("order_node", self._after_order, {
            "tracking_node": "tracking_node", END: END,
        })
        graph.add_edge("tracking_node", END)
        return graph.compile(checkpointer=self.checkpointer)

    async def aclose(self) -> None:
        close = getattr(self.mcp, "aclose", None)
        if close is not None:
            try:
                await close()
            except Exception:
                pass

    # --- deterministic tool helper ----------------------------------------

    @staticmethod
    def _merge_metrics(base: dict | None, *, node: str | None = None, llm_calls: int = 0,
                       llm_ms: int = 0, tool_ms: int = 0, rl_waits: int = 0,
                       rl_wait_ms: int = 0, rl_retries: int = 0) -> dict:
        m = copy.deepcopy(base) if isinstance(base, dict) else {}
        m["llm_calls"] = int(m.get("llm_calls", 0)) + int(llm_calls)
        m["llm_ms"] = int(m.get("llm_ms", 0)) + int(llm_ms)
        m["tool_ms"] = int(m.get("tool_ms", 0)) + int(tool_ms)
        m["rate_limit_waits"] = int(m.get("rate_limit_waits", 0)) + int(rl_waits)
        m["rate_limit_wait_ms"] = int(m.get("rate_limit_wait_ms", 0)) + int(rl_wait_ms)
        m["rate_limit_retries"] = int(m.get("rate_limit_retries", 0)) + int(rl_retries)
        if node:
            nodes = m.setdefault("nodes", {})
            nd = nodes.setdefault(node, {"llm_calls": 0, "llm_ms": 0, "tool_ms": 0})
            nd["llm_calls"] = int(nd.get("llm_calls", 0)) + int(llm_calls)
            nd["llm_ms"] = int(nd.get("llm_ms", 0)) + int(llm_ms)
            nd["tool_ms"] = int(nd.get("tool_ms", 0)) + int(tool_ms)
        return m

    def _llm_stats_snapshot(self) -> dict:
        stats = getattr(self.llm, "stats", None)
        if not isinstance(stats, dict):
            return {"rate_limit_waits": 0, "rate_limit_wait_ms": 0, "rate_limit_retries": 0}
        return {k: int(stats.get(k, 0)) for k in
                ("rate_limit_waits", "rate_limit_wait_ms", "rate_limit_retries")}

    @staticmethod
    def _stats_delta(before: dict, after: dict) -> tuple[int, int, int]:
        return (
            after.get("rate_limit_waits", 0) - before.get("rate_limit_waits", 0),
            after.get("rate_limit_wait_ms", 0) - before.get("rate_limit_wait_ms", 0),
            after.get("rate_limit_retries", 0) - before.get("rate_limit_retries", 0),
        )

    def _emit_event(self, event_type: str, payload: dict | None = None) -> None:
        if self._event_sink is None:
            return
        event = {"type": event_type}
        if payload:
            event.update(payload)
        try:
            self._event_sink(event)
        except Exception:
            pass

    def _emit_confirmation_request(self, pending: dict, question: str) -> None:
        self._emit_event("confirmation_request", {
            "confirmation_id": pending.get("confirmation_id"),
            "expires_at": pending.get("expires_at"),
            "restaurant": pending.get("restaurant"),
            "items": pending.get("items"),
            "total": pending.get("total"),
            "eta_minutes": pending.get("eta_minutes"),
            "delivery_address": pending.get("delivery_address"),
            "requires_high_value_ack": pending.get("requires_high_value_ack", False),
            "over_budget": pending.get("over_budget", False),
            "budget": pending.get("budget"),
            "question": question,
        })

    async def _call_tool_det(
        self, name: str, arguments: dict, turn: int, trace: list[dict], call_id: str | None = None
    ):
        rec = TraceRecorder(turn=turn, entries=list(trace or []))
        cid = call_id or f"call_{name}_{turn}"
        self._emit_event("tool_call", {
            "call_id": cid, "tool": name, "arguments": arguments or {}, "status": "running",
        })
        started = time.perf_counter()
        ok, result, error = True, None, None
        try:
            result = await self.mcp.call_tool(name, arguments)
            if not isinstance(result, dict):
                result = {"value": result}
        except ToolError as exc:
            ok, error = False, exc.to_dict()
        except Exception as exc:
            ok, error = False, {"code": "TOOL_ERROR", "message": str(exc) or "tool call failed", "hint": None}
        latency_ms = int((time.perf_counter() - started) * 1000)
        rec.record(
            name, arguments,
            result=result if ok else None,
            error=None if ok else error,
            ok=ok, latency_ms=latency_ms,
            call_id=cid,
        )
        self._emit_event("tool_result", {
            "call_id": cid, "tool": name, "ok": ok, "latency_ms": latency_ms,
            "result": result if ok else None, "error": None if ok else error,
        })
        if ok and name in ("view_cart", "add_to_cart") and isinstance(result, dict) and "items" in result:
            self._emit_event("cart_update", {"cart": result})
        return ok, result, error, rec.entries

    # --- LLM tool loop used by clarifier/search/cart ----------------------

    async def _run_llm_loop(
        self,
        state: AgentState,
        *,
        node_name: str,
        allowed_tools: set[str] | frozenset[str],
        extra_context: str = "",
    ) -> dict:
        turn = state.get("turn", 0)
        trace = list(state.get("trace") or [])
        rec = TraceRecorder(turn=turn, entries=trace)
        llm_calls = state.get("llm_calls", 0)
        cart = state.get("cart") or {}
        profile = state.get("profile") or {}
        summary = state.get("summary") or ""
        history = state.get("base_history") if "base_history" in state else (state.get("history") or [])
        user_message = state.get("user_message") or ""
        seen_restaurants = set(state.get("seen_restaurant_ids") or []) | _ids_in(user_message, REST_ID_RE)
        seen_dishes = set(state.get("seen_dish_ids") or []) | _ids_in(user_message, DISH_ID_RE)
        for it in (cart.get("items") if isinstance(cart, dict) else None) or []:
            if isinstance(it, dict):
                if it.get("dish_id"):
                    seen_dishes.add(it["dish_id"])
                if it.get("restaurant_id"):
                    seen_restaurants.add(it["restaurant_id"])
        if isinstance(cart, dict) and isinstance(cart.get("restaurant"), dict) and cart["restaurant"].get("id"):
            seen_restaurants.add(cart["restaurant"]["id"])
        menu_cache: dict[str, tuple[dict, bool]] = {}
        search_cache: dict[str, dict] = {}

        def seen_update() -> dict:
            return {
                "seen_restaurant_ids": sorted(seen_restaurants),
                "seen_dish_ids": sorted(seen_dishes),
            }

        system = build_system_prompt(profile, cart, summary, node=node_name)
        if extra_context:
            system += "\n\n" + extra_context[:1200]
        messages = [{"role": "system", "content": system}]
        messages.extend(to_llm_messages(history, max_messages=LLM_HISTORY_MESSAGES))
        messages.append({"role": "user", "content": state.get("user_message") or ""})

        try:
            all_tools = await self.mcp.list_tools()
        except Exception:
            all_tools = []
        allowed = set(allowed_tools)
        tools = []
        for t in all_tools:
            if not isinstance(t, dict) or (t.get("function") or {}).get("name") not in allowed:
                continue
            tool = copy.deepcopy(t)
            fn = tool.get("function") or {}
            desc = fn.get("description")
            if isinstance(desc, str) and len(desc) > 160:
                fn["description"] = desc[:157] + "..."
            tools.append(tool)

        mutations: list[str] = []
        executed: list[str] = []
        last_tool_calls: list[dict] = list(state.get("last_tool_calls") or [])
        retries = 0
        node_llm_calls = 0
        node_llm_ms = 0
        node_tool_ms = 0
        node_rl_waits = 0
        node_rl_wait_ms = 0
        node_rl_retries = 0

        def metrics_update() -> dict:
            return {
                "metrics": self._merge_metrics(
                    state.get("metrics"), node=node_name,
                    llm_calls=node_llm_calls, llm_ms=node_llm_ms, tool_ms=node_tool_ms,
                    rl_waits=node_rl_waits, rl_wait_ms=node_rl_wait_ms,
                    rl_retries=node_rl_retries,
                )
            }

        for _ in range(self.max_agent_steps):
            llm_calls += 1
            node_llm_calls += 1
            est = estimate_prompt_tokens(messages, tools)
            logger.info(
                "llm_call node=%s prompt_tokens_est=%d messages=%d tools=%d",
                node_name, est, len(messages), len(tools),
            )
            stats_before = self._llm_stats_snapshot()
            llm_started = time.perf_counter()
            try:
                message = await self.llm.chat(messages, tools)
            except Exception as exc:
                node_llm_ms += int((time.perf_counter() - llm_started) * 1000)
                dw, dwms, dr = self._stats_delta(stats_before, self._llm_stats_snapshot())
                node_rl_waits += dw
                node_rl_wait_ms += dwms
                node_rl_retries += dr
                return {
                    "final_text": PROVIDER_FAILURE_MESSAGE, "error": "provider_unavailable",
                    "error_code": _error_code(exc),
                    "trace": rec.entries, "llm_calls": llm_calls, "cart": cart,
                    "mutations": mutations, "executed": executed,
                    "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
                }
            node_llm_ms += int((time.perf_counter() - llm_started) * 1000)
            dw, dwms, dr = self._stats_delta(stats_before, self._llm_stats_snapshot())
            node_rl_waits += dw
            node_rl_wait_ms += dwms
            node_rl_retries += dr
            if not isinstance(message, dict):
                return {
                    "final_text": MALFORMED_MESSAGE, "error": "malformed_tool_call",
                    "trace": rec.entries, "llm_calls": llm_calls, "cart": cart,
                    "mutations": mutations, "executed": executed,
                    "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
                }
            try:
                parsed = validate_message(message)
            except MalformedToolCall as exc:
                if retries == 0:
                    retries += 1
                    messages.append({"role": "assistant", "content": str(message.get("content") or "")})
                    messages.append({
                        "role": "user",
                        "content": (
                            "Your previous tool call had invalid JSON arguments: "
                            f"{exc}. Retry once with valid JSON object arguments."
                        ),
                    })
                    continue
                return {
                    "final_text": MALFORMED_MESSAGE, "error": "malformed_tool_call",
                    "trace": rec.entries, "llm_calls": llm_calls, "cart": cart,
                    "mutations": mutations, "executed": executed,
                    "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
                }
            if not parsed:
                final_text = (message.get("content") or "").strip()
                if not final_text:
                    final_text = "I'm sorry, I didn't get a response. Please try again."
                return {
                    "final_text": final_text, "error": None,
                    "trace": rec.entries, "llm_calls": llm_calls, "cart": cart,
                    "mutations": mutations, "executed": executed,
                    "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
                }
            last_tool_calls = _assistant_tool_calls(parsed)
            messages.append({
                "role": "assistant",
                "content": message.get("content"),
                "tool_calls": last_tool_calls,
            })
            for p in parsed:
                name, args = p["name"], p["arguments"]
                if name not in allowed:
                    self._emit_event("tool_call", {
                        "call_id": p["id"], "tool": name, "arguments": args or {},
                        "status": "running",
                    })
                    err = {
                        "code": "TOOL_NOT_ALLOWED",
                        "message": f"{name} is not allowed in {node_name}",
                        "hint": None,
                    }
                    rec.record(name, args, error=err, ok=False, latency_ms=0, call_id=p["id"])
                    self._emit_event("tool_result", {
                        "call_id": p["id"], "tool": name, "ok": False, "latency_ms": 0,
                        "result": None, "error": err,
                    })
                    messages.append({
                        "role": "tool", "tool_call_id": p["id"], "name": name,
                        "content": json.dumps({"error": err}),
                    })
                    continue
                arg_err = _validate_tool_args(name, args or {}, node_name, seen_restaurants, seen_dishes)
                if arg_err:
                    self._emit_event("tool_call", {
                        "call_id": p["id"], "tool": name, "arguments": args or {},
                        "status": "running",
                    })
                    rec.record(name, args, error=arg_err, ok=False, latency_ms=0, call_id=p["id"])
                    self._emit_event("tool_result", {
                        "call_id": p["id"], "tool": name, "ok": False, "latency_ms": 0,
                        "result": None, "error": arg_err,
                    })
                    messages.append({
                        "role": "tool", "tool_call_id": p["id"], "name": name,
                        "content": json.dumps({"error": arg_err}),
                    })
                    continue
                cached_menu = menu_cache.get((args or {}).get("restaurant_id")) if name == "get_menu" else None
                if cached_menu is not None:
                    cached_result, unfiltered = cached_menu
                    if unfiltered:
                        cached_result = _filter_menu_result(cached_result, args or {})
                    compact = compact_tool_result(name, cached_result)
                    if isinstance(compact, dict):
                        compact["cached_from_earlier_in_turn"] = True
                    messages.append({
                        "role": "tool", "tool_call_id": p["id"], "name": name,
                        "content": json.dumps(compact, ensure_ascii=False, separators=(",", ":")),
                    })
                    continue
                search_key = None
                if name == "search_restaurants":
                    try:
                        search_key = json.dumps(args or {}, sort_keys=True, default=str)
                    except Exception:
                        search_key = str(args)
                    cached_search = search_cache.get(search_key)
                    if cached_search is not None:
                        compact = compact_tool_result(name, cached_search)
                        if isinstance(compact, dict):
                            compact["cached_from_earlier_in_turn"] = True
                        messages.append({
                            "role": "tool", "tool_call_id": p["id"], "name": name,
                            "content": json.dumps(compact, ensure_ascii=False, separators=(",", ":")),
                        })
                        continue
                self._emit_event("tool_call", {
                    "call_id": p["id"], "tool": name, "arguments": args or {},
                    "status": "running",
                })
                started = time.perf_counter()
                ok, result, error = True, None, None
                try:
                    result = await self.mcp.call_tool(name, args)
                    if not isinstance(result, dict):
                        result = {"value": result}
                except ToolError as exc:
                    ok, error = False, exc.to_dict()
                except Exception as exc:
                    ok, error = False, {
                        "code": "TOOL_ERROR", "message": str(exc) or "tool call failed", "hint": None
                    }
                latency_ms = int((time.perf_counter() - started) * 1000)
                node_tool_ms += latency_ms
                rec.record(
                    name, args,
                    result=result if ok else None,
                    error=None if ok else error,
                    ok=ok, latency_ms=latency_ms, call_id=p["id"],
                )
                self._emit_event("tool_result", {
                    "call_id": p["id"], "tool": name, "ok": ok, "latency_ms": latency_ms,
                    "result": result if ok else None, "error": None if ok else error,
                })
                executed.append(name)
                if ok and name == "add_to_cart":
                    mutations.append(name)
                if ok and name in ("view_cart", "add_to_cart") and isinstance(result, dict) and "items" in result:
                    cart = result
                    self._emit_event("cart_update", {"cart": result})
                retry_compact = None
                early_reply = None
                if ok:
                    _collect_seen_ids(name, result, seen_restaurants, seen_dishes)
                    if name == "get_menu":
                        rid = (args or {}).get("restaurant_id")
                        if rid:
                            unfiltered = not any(
                                (args or {}).get(k) is not None for k in
                                ("max_price", "spice_max", "veg_only", "query")
                            )
                            menu_cache[rid] = (result, unfiltered)
                    if name == "search_restaurants" and isinstance(result, dict):
                        if search_key is not None:
                            search_cache[search_key] = result
                        if result.get("total") == 0:
                            early_reply = _absent_cuisine_reply(result)
                        if not early_reply:
                            alt_args = _fallback_search_args(args or {}) if result.get("total") == 0 else None
                            if alt_args is not None:
                                retry_id = f"{p['id']}_retry"
                                self._emit_event("tool_call", {
                                    "call_id": retry_id, "tool": name, "arguments": alt_args,
                                    "status": "running",
                                })
                                r_ok, r_result, r_error = True, None, None
                                r_started = time.perf_counter()
                                try:
                                    r_result = await self.mcp.call_tool(name, alt_args)
                                    if not isinstance(r_result, dict):
                                        r_result = {"value": r_result}
                                except ToolError as exc:
                                    r_ok, r_error = False, exc.to_dict()
                                except Exception as exc:
                                    r_ok, r_error = False, {
                                        "code": "TOOL_ERROR", "message": str(exc) or "tool call failed",
                                        "hint": None,
                                    }
                                r_latency = int((time.perf_counter() - r_started) * 1000)
                                node_tool_ms += r_latency
                                rec.record(
                                    name, alt_args, result=r_result if r_ok else None,
                                    error=None if r_ok else r_error, ok=r_ok,
                                    latency_ms=r_latency, call_id=retry_id,
                                )
                                self._emit_event("tool_result", {
                                    "call_id": retry_id, "tool": name, "ok": r_ok,
                                    "latency_ms": r_latency,
                                    "result": r_result if r_ok else None,
                                    "error": None if r_ok else r_error,
                                })
                                if r_ok:
                                    _collect_seen_ids(name, r_result, seen_restaurants, seen_dishes)
                                    try:
                                        alt_key = json.dumps(alt_args, sort_keys=True, default=str)
                                    except Exception:
                                        alt_key = str(alt_args)
                                    if isinstance(r_result, dict):
                                        search_cache[alt_key] = r_result
                                    early_reply = _absent_cuisine_reply(r_result)
                                    if not early_reply:
                                        retry_compact = compact_tool_result(name, r_result)
                                else:
                                    retry_compact = {"error": r_error}
                if early_reply:
                    return {
                        "final_text": early_reply, "error": None,
                        "trace": rec.entries, "llm_calls": llm_calls, "cart": cart,
                        "mutations": mutations, "executed": executed,
                        "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
                    }
                compact = compact_tool_result(name, result if ok else {"error": error})
                if retry_compact is not None:
                    compact = {
                        "attempt": compact,
                        "retry_after_empty": retry_compact,
                        "note": "First search returned 0 results; retried once with relaxed arguments.",
                    }
                messages.append({
                    "role": "tool", "tool_call_id": p["id"], "name": name,
                    "content": json.dumps(compact, ensure_ascii=False, separators=(",", ":")),
                })
        return {
            "final_text": _max_steps_fallback(rec.entries),
            "error": "max_steps", "trace": rec.entries, "llm_calls": llm_calls,
            "cart": cart, "mutations": mutations, "executed": executed,
            "last_tool_calls": last_tool_calls, **seen_update(), **metrics_update(),
        }

    # --- router -----------------------------------------------------------

    async def _classify_with_llm(self, state: AgentState):
        """Return (route, affirmative, llm_calls, error, final_text, error_code, metrics_delta).
        """
        payload = {
            "profile": state.get("profile") or {},
            "cart": state.get("cart") or {},
            "pending_confirmation": bool(state.get("pending")),
        }
        messages = [
            {
                "role": "system",
                "content": (
                    "Classify the user's message for a food-ordering agent. Reply with exactly one word: "
                    "order, edit, confirm, track, or other. Use confirm only for a reply to a pending "
                    "preview (yes/no). Use edit for cart changes. Use other for off-topic/unknown.\n"
                    + json.dumps(payload)
                ),
            },
            {"role": "user", "content": state.get("user_message") or ""},
        ]
        stats_before = self._llm_stats_snapshot()
        started = time.perf_counter()
        try:
            msg = await self.llm.chat(messages, [])
        except Exception as exc:
            llm_ms = int((time.perf_counter() - started) * 1000)
            dw, dwms, dr = self._stats_delta(stats_before, self._llm_stats_snapshot())
            delta = {"llm_calls": 1, "llm_ms": llm_ms,
                     "rl_waits": dw, "rl_wait_ms": dwms, "rl_retries": dr}
            return ("other", False, 1, "provider_unavailable", PROVIDER_FAILURE_MESSAGE,
                    _error_code(exc), delta)
        llm_ms = int((time.perf_counter() - started) * 1000)
        dw, dwms, dr = self._stats_delta(stats_before, self._llm_stats_snapshot())
        delta = {"llm_calls": 1, "llm_ms": llm_ms,
                 "rl_waits": dw, "rl_wait_ms": dwms, "rl_retries": dr}
        content = (msg.get("content") or "").strip().lower()
        route = content.split()[0].strip(".,!:;") if content.split() else "other"
        if route not in {"order", "edit", "confirm", "track", "other"}:
            route = "other"
        affirmative = route == "confirm" and is_affirmative(state.get("user_message") or "")
        return (route, affirmative, 1, None, "", None, delta)

    async def _router_step(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        rec = TraceRecorder(turn=turn, entries=[])
        llm_calls = state.get("llm_calls", 0)
        router_started = time.perf_counter()
        ok, cart_result, error, trace = await self._call_tool_det(
            "view_cart", {}, turn, rec.entries, call_id=f"call_view_cart_{turn}"
        )
        router_tool_ms = int((time.perf_counter() - router_started) * 1000)
        rec.entries = trace
        cart = cart_result if ok and isinstance(cart_result, dict) else {"error": error}
        text = state.get("user_message") or ""
        pending = state.get("pending")
        text_budget = parse_text_budget(text)
        classified = classify_regex(text, pending=pending, cart=cart)
        err = None
        error_code = None
        final_text = ""
        router_llm_calls = 0
        router_llm_ms = 0
        router_rl_waits = 0
        router_rl_wait_ms = 0
        router_rl_retries = 0
        if classified is None:
            (route, affirmative, extra_calls, err, final_text, error_code,
             delta) = await self._classify_with_llm({**state, "cart": cart})
            llm_calls += extra_calls
            router_llm_calls = delta.get("llm_calls", 0)
            router_llm_ms = delta.get("llm_ms", 0)
            router_rl_waits = delta.get("rl_waits", 0)
            router_rl_wait_ms = delta.get("rl_wait_ms", 0)
            router_rl_retries = delta.get("rl_retries", 0)
            needs_clarification = False
        else:
            route, affirmative, needs_clarification = classified
        if route == "other" and not final_text:
            final_text = other_reply(text)
        return {
            "route": route,
            "affirmative": affirmative,
            "needs_clarification": needs_clarification,
            "cart": cart,
            "trace": rec.entries,
            "llm_calls": llm_calls,
            "error": err,
            "error_code": error_code,
            "final_text": final_text,
            "text_budget": text_budget,
            "budget_repair_message": None,
            "budget_repair_attempts": 0,
            "budget_repair_pending": False,
            "metrics": self._merge_metrics(
                state.get("metrics"), node="router",
                llm_calls=router_llm_calls, llm_ms=router_llm_ms, tool_ms=router_tool_ms,
                rl_waits=router_rl_waits, rl_wait_ms=router_rl_wait_ms,
                rl_retries=router_rl_retries,
            ),
        }

    async def _router_node(self, state: AgentState) -> dict:
        return await self._router_step(state)

    def _after_router(self, state: AgentState) -> str:
        if state.get("error"):
            return END
        route = state.get("route")
        if route == "other":
            return END
        if route == "confirm":
            return "confirmation_node"
        if route == "track":
            return "tracking_node"
        if state.get("needs_clarification"):
            return "clarifier"
        if route == "order":
            return "search_agent"
        if route == "edit":
            return "cart_agent"
        return END

    # --- clarifier --------------------------------------------------------

    async def _clarifier_node(self, state: AgentState) -> dict:
        res = await self._run_llm_loop(
            state,
            node_name="clarifier",
            allowed_tools=NODE_TOOLS["clarifier"],
        )
        return {
            "final_text": res["final_text"],
            "error": res["error"],
            "error_code": res.get("error_code"),
            "trace": res["trace"],
            "llm_calls": res["llm_calls"],
            "cart": res["cart"],
            "last_tool_calls": res.get("last_tool_calls") or [],
            "metrics": res.get("metrics") or state.get("metrics") or {},
        }

    # --- search agent -----------------------------------------------------

    async def _search_agent_node(self, state: AgentState) -> dict:
        res = await self._run_llm_loop(
            state,
            node_name="search_agent",
            allowed_tools=NODE_TOOLS["search_agent"],
        )
        texts = list(state.get("agent_texts") or [])
        if res["final_text"]:
            texts.append(res["final_text"])
        return {
            "final_text": res["final_text"],
            "error": res["error"],
            "error_code": res.get("error_code"),
            "trace": res["trace"],
            "llm_calls": res["llm_calls"],
            "cart": res["cart"],
            "search_summary": res["final_text"],
            "agent_texts": texts,
            "last_tool_calls": res.get("last_tool_calls") or [],
            "seen_restaurant_ids": res.get("seen_restaurant_ids") or state.get("seen_restaurant_ids") or [],
            "seen_dish_ids": res.get("seen_dish_ids") or state.get("seen_dish_ids") or [],
            "metrics": res.get("metrics") or state.get("metrics") or {},
        }

    def _after_search(self, state: AgentState) -> str:
        if state.get("error"):
            return END
        if DISH_ID_RE.search(state.get("final_text") or ""):
            return "cart_agent"
        return END

    # --- cart agent -------------------------------------------------------

    async def _cart_agent_node(self, state: AgentState) -> dict:
        extra = ""
        if state.get("search_summary"):
            extra = "SEARCH AGENT FINDINGS:\n" + state["search_summary"]
        if state.get("budget_repair_message"):
            repair = "BUDGET REPAIR REQUIRED:\n" + state["budget_repair_message"]
            extra = repair + ("\n\n" + extra if extra else "")
        res = await self._run_llm_loop(
            state,
            node_name="cart_agent",
            allowed_tools=NODE_TOOLS["cart_agent"],
            extra_context=extra,
        )
        mutated = "add_to_cart" in res["mutations"]
        texts = list(state.get("agent_texts") or [])
        if res["final_text"]:
            texts.append(res["final_text"])
        final_text = res["final_text"]
        if state.get("budget_repair_pending") and not mutated:
            cart_now = res["cart"] if isinstance(res.get("cart"), dict) else (state.get("cart") or {})
            total_now = cart_now.get("total")
            budget = state.get("text_budget")
            final_text = (
                f"Cart total Rs {total_now} exceeds your Rs {budget} budget; "
                "I can't adjust the cart further here. Would you like to reduce the quantity "
                f"or pick a cheaper option under Rs {budget}?"
            )
            texts.append(final_text)
        updates = {
            "final_text": final_text,
            "error": res["error"],
            "error_code": res.get("error_code"),
            "trace": res["trace"],
            "llm_calls": res["llm_calls"],
            "cart": res["cart"],
            "cart_mutated": mutated,
            "agent_texts": texts,
            "last_tool_calls": res.get("last_tool_calls") or [],
            "seen_restaurant_ids": res.get("seen_restaurant_ids") or state.get("seen_restaurant_ids") or [],
            "seen_dish_ids": res.get("seen_dish_ids") or state.get("seen_dish_ids") or [],
            "budget_repair_pending": False,
            "budget_repair_message": None,
            "metrics": res.get("metrics") or state.get("metrics") or {},
        }
        if mutated:
            updates["pending"] = None
        return updates

    def _after_cart(self, state: AgentState) -> str:
        if state.get("error"):
            return END
        return "verifier" if state.get("cart_mutated") else END

    # --- verifier (deterministic, no LLM) ---------------------------------

    async def _verifier_node(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        verifier_started = time.perf_counter()
        ok, cart_result, error, trace = await self._call_tool_det(
            "view_cart", {}, turn, state.get("trace") or [], call_id=f"call_verify_cart_{turn}"
        )
        verifier_metrics = self._merge_metrics(
            state.get("metrics"), node="verifier",
            tool_ms=int((time.perf_counter() - verifier_started) * 1000),
        )
        if not ok:
            return {
                "verification_ok": False,
                "final_text": f"I can't preview the cart right now: {(error or {}).get('message', 'view_cart failed')}",
                "pending": None, "trace": trace, "error": (error or {}).get("code"),
                "metrics": verifier_metrics,
            }
        cart = cart_result if isinstance(cart_result, dict) else {}
        items = cart.get("items") or []
        violations = cart.get("violations") or []
        restaurant = cart.get("restaurant") or {}
        budget = cart.get("budget")
        total = cart.get("total")
        over_budget = bool(cart.get("over_budget")) or (
            budget is not None and total is not None and total > budget
        )
        closed = isinstance(restaurant, dict) and restaurant.get("is_open") is False
        reasons = []
        if not items:
            reasons.append("cart is empty")
        for v in violations:
            reasons.append(v.get("reason") or v.get("code") or "cart violation")
        if closed:
            reasons.append(f"{restaurant.get('name') or restaurant.get('id')} is closed")
        text_budget = state.get("text_budget")
        over_text_budget = (
            text_budget is not None and total is not None and total > text_budget
        )
        if not reasons and over_text_budget:
            attempts = int(state.get("budget_repair_attempts") or 0)
            if attempts < 1:
                repair = (
                    f"Cart total Rs {total} exceeds the user's Rs {text_budget} budget. "
                    f"Reduce quantity or pick something cheaper so the total is at most Rs {text_budget}."
                )
                return {
                    "verification_ok": False,
                    "budget_repair_pending": True,
                    "budget_repair_message": repair,
                    "budget_repair_attempts": attempts + 1,
                    "pending": None, "cart": cart, "trace": trace, "error": None,
                    "metrics": verifier_metrics,
                }
            return {
                "verification_ok": False,
                "budget_repair_pending": False,
                "pending": None, "cart": cart, "trace": trace, "error": None,
                "final_text": (
                    f"Cart total Rs {total} exceeds your Rs {text_budget} budget. "
                    "Would you like me to reduce the quantity or pick a cheaper option "
                    f"under Rs {text_budget}?"
                ),
                "metrics": verifier_metrics,
            }
        if over_budget:
            reasons.append(f"total Rs {total} exceeds budget Rs {budget}")
        if reasons:
            return {
                "verification_ok": False,
                "budget_repair_pending": False,
                "final_text": "I can't preview that cart: " + "; ".join(reasons) + ".",
                "pending": None, "cart": cart, "trace": trace, "error": None,
                "metrics": verifier_metrics,
            }
        return {
            "verification_ok": True,
            "budget_repair_pending": False,
            "pending": None,
            "cart": cart, "trace": trace, "error": None,
            "metrics": verifier_metrics,
        }

    def _after_verifier(self, state: AgentState) -> str:
        if state.get("budget_repair_pending"):
            return "cart_agent"
        return "preview_node" if state.get("verification_ok") else END

    # --- preview (deterministic, no LLM) ----------------------------------

    async def _preview_node(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        preview_args = {}
        if state.get("text_budget") is not None:
            preview_args["budget_override"] = int(state["text_budget"])
        preview_started = time.perf_counter()
        ok, preview, error, trace = await self._call_tool_det(
            "preview_order", preview_args, turn, state.get("trace") or [], call_id=f"call_preview_{turn}"
        )
        preview_metrics = self._merge_metrics(
            state.get("metrics"), node="preview_node",
            tool_ms=int((time.perf_counter() - preview_started) * 1000),
        )
        if not ok:
            code = (error or {}).get("code")
            msg = (error or {}).get("message", "preview failed")
            if code == "OVER_BUDGET":
                text = f"{msg}. Should I raise the budget or drop an item?"
            elif code == "HIGH_VALUE_ACK_REQUIRED":
                text = f"{msg}. Please confirm the high-value total explicitly."
            else:
                text = f"I couldn't preview that order: {msg}"
            return {
                "verification_ok": False,
                "pending": None,
                "final_text": text,
                "trace": trace,
                "error": code,
                "metrics": preview_metrics,
            }
        cart = state.get("cart") or {}
        total = preview.get("total") or 0
        budget = preview.get("budget")
        requires_high = bool(preview.get("requires_high_value_ack")) or total > 2000
        over_budget = bool(preview.get("over_budget")) or (
            budget is not None and total > budget
        )
        pending = {
            "confirmation_id": preview.get("confirmation_id"),
            "cart_hash": _cart_hash(cart),
            "expires_at": preview.get("expires_at"),
            "restaurant": preview.get("restaurant"),
            "items": preview.get("items"),
            "total": preview.get("total"),
            "eta_minutes": preview.get("eta_minutes"),
            "delivery_address": preview.get("delivery_address"),
            "requires_high_value_ack": requires_high,
            "over_budget": over_budget,
            "high_value_ack": False,
            "over_budget_ack": False,
            "budget": budget,
            "stage": "confirm",
        }
        texts = [t for t in (state.get("agent_texts") or []) if t]
        preview_text = _format_preview(preview)
        texts.append(preview_text)
        self._emit_confirmation_request(pending, "Place this order?")
        return {
            "preview": preview,
            "pending": pending,
            "final_text": "\n\n".join(texts),
            "trace": trace,
            "error": None,
            "verification_ok": True,
            "metrics": preview_metrics,
        }

    def _after_preview(self, state: AgentState) -> str:
        if state.get("pending") and state.get("pending", {}).get("confirmation_id"):
            return "confirmation_node"
        return END

    # --- confirmation gate (deterministic interrupt, no LLM) --------------

    def _confirmation_payload(self, pending: dict, *, stage: str = "confirm",
                              question: str = "Place this order?") -> dict:
        return {
            "type": "confirmation_request",
            "stage": stage,
            "confirmation_id": pending.get("confirmation_id"),
            "expires_at": pending.get("expires_at"),
            "restaurant": pending.get("restaurant"),
            "items": pending.get("items"),
            "total": pending.get("total"),
            "eta_minutes": pending.get("eta_minutes"),
            "delivery_address": pending.get("delivery_address"),
            "requires_high_value_ack": pending.get("requires_high_value_ack", False),
            "over_budget": pending.get("over_budget", False),
            "budget": pending.get("budget"),
            "question": question,
        }

    def _resume_outcome(self, resume, state: AgentState, pending: dict) -> tuple[str, dict]:
        resume = resume if isinstance(resume, dict) else {}
        route = resume.get("route") or "confirm"
        affirmative = bool(resume.get("affirmative"))
        updates = {
            k: resume[k]
            for k in (
                "user_message", "turn", "profile", "base_history", "summary",
                "cart", "trace", "llm_calls", "affirmative", "needs_clarification",
                "text_budget", "budget_repair_message", "budget_repair_attempts",
                "budget_repair_pending", "metrics",
            )
            if k in resume
        }
        current_cart = resume.get("cart") or state.get("cart") or {}
        if route == "confirm" and affirmative:
            expected = pending.get("cart_hash")
            actual = _cart_hash(current_cart)
            if expected and actual != expected:
                updates.update({
                    "pending": None,
                    "confirmed": False,
                    "route": "stale",
                    "final_text": "Your cart changed since that preview. I'll show you a fresh preview.",
                })
                return "stale", updates
            return "affirm", updates
        if route == "edit":
            updates.update({"pending": None, "confirmed": False, "route": "edit"})
            return "edit", updates
        updates.update({
            "pending": None,
            "confirmed": False,
            "route": "cancelled",
            "final_text": "Okay, I won't place that order.",
        })
        return "cancel", updates

    def _advance_after_ack(self, pending: dict, updates: dict,
                           total: int, budget) -> dict:
        requires_high = bool(pending.get("requires_high_value_ack")) or total > 2000
        over_budget = bool(pending.get("over_budget")) or (
            budget is not None and total > budget
        )
        updated = {**pending, "requires_high_value_ack": requires_high, "over_budget": over_budget}
        if requires_high and not updated.get("high_value_ack"):
            updated["stage"] = "high_value_ack"
            question = (
                f"Total Rs {total} is above Rs 2000. "
                "Please reply yes again to confirm this high-value order."
            )
            updates.update({
                "pending": updated, "confirmed": False, "route": "need_ack",
                "final_text": question,
            })
            self._emit_confirmation_request(updated, question)
            return updates
        if over_budget and not updated.get("over_budget_ack"):
            updated["stage"] = "over_budget_ack"
            question = (
                f"This order total Rs {total} exceeds your budget Rs {budget}. "
                "Please reply yes to explicitly confirm you want to proceed over budget."
            )
            updates.update({
                "pending": updated, "confirmed": False, "route": "need_ack",
                "final_text": question,
            })
            self._emit_confirmation_request(updated, question)
            return updates
        updated["stage"] = "confirmed"
        updates.update({"pending": updated, "confirmed": True, "route": "confirm"})
        return updates

    def _state_resume(self, state: AgentState) -> dict:
        return {
            k: state.get(k)
            for k in (
                "user_message", "turn", "profile", "base_history", "summary",
                "cart", "trace", "llm_calls", "affirmative", "needs_clarification", "route",
                "text_budget", "budget_repair_message", "budget_repair_attempts",
                "budget_repair_pending", "metrics",
            )
            if k in state
        }

    async def _confirmation_node(self, state: AgentState) -> dict:
        pending = state.get("pending")
        if not pending or not pending.get("confirmation_id"):
            return {
                "route": "no_pending",
                "confirmed": False,
                "final_text": "There's no preview to confirm yet. Tell me what you'd like to order.",
            }
        total = pending.get("total") or 0
        budget = pending.get("budget")

        # Subsequent explicit ack stages are driven by the router classification
        # of the next user message (no second interrupt needed).
        if pending.get("stage") in ("high_value_ack", "over_budget_ack"):
            outcome, updates = self._resume_outcome(self._state_resume(state), state, pending)
            if outcome != "affirm":
                return updates
            updated = {**pending}
            if pending["stage"] == "high_value_ack":
                updated["high_value_ack"] = True
            else:
                updated["over_budget_ack"] = True
            return self._advance_after_ack(updated, updates, total, budget)

        # First preview confirmation: the LangGraph interrupt() gate.
        resume = interrupt(self._confirmation_payload(pending))
        outcome, updates = self._resume_outcome(resume, state, pending)
        if outcome != "affirm":
            return updates
        return self._advance_after_ack(pending, updates, total, budget)

    def _after_confirmation(self, state: AgentState) -> str:
        route = state.get("route")
        if route == "confirm" and state.get("confirmed") and state.get("pending"):
            return "order_node"
        if route == "edit":
            return "cart_agent"
        if route == "stale":
            cart = state.get("cart") or {}
            return "verifier" if cart.get("items") else END
        return END

    # --- order (ONLY node with place_order) -------------------------------

    async def _order_node(self, state: AgentState) -> dict:
        pending = state.get("pending")
        if not state.get("confirmed") or not pending or not pending.get("confirmation_id"):
            return {
                "final_text": "I can't place an order without a confirmed preview.",
                "pending": None, "confirmed": False, "order_result": {},
            }
        turn = state.get("turn", 0)
        cid = pending["confirmation_id"]
        total = pending.get("total") or 0
        budget = pending.get("budget")
        requires_high = bool(pending.get("requires_high_value_ack")) or total > 2000
        over_budget = bool(pending.get("over_budget")) or (
            budget is not None and total > budget
        )
        if requires_high and not pending.get("high_value_ack"):
            return {
                "final_text": (
                    f"Total Rs {total} is above Rs 2000. Please confirm the high-value total explicitly."
                ),
                "confirmed": False, "order_result": {}, "pending": pending,
            }
        if over_budget and not pending.get("over_budget_ack"):
            return {
                "final_text": (
                    "This order is over your budget. Please explicitly acknowledge the "
                    "over-budget total before I place it."
                ),
                "confirmed": False, "order_result": {}, "pending": pending,
            }
        args = {"confirmation_id": cid}
        if requires_high:
            args["acknowledge_high_value"] = True
        if over_budget:
            args["acknowledge_over_budget"] = True
        place_started = time.perf_counter()
        ok, order, error, trace = await self._call_tool_det(
            "place_order", args, turn, state.get("trace") or [], call_id=f"call_place_{turn}"
        )
        order_tool_ms = int((time.perf_counter() - place_started) * 1000)
        if not ok:
            code = (error or {}).get("code")
            message = (error or {}).get("message") or "place_order failed"
            if code == "CART_CHANGED":
                text = "Your cart changed since the preview, so I didn't place it. Please preview again."
            elif code == "HIGH_VALUE_ACK_REQUIRED":
                text = f"{message}. Please confirm the high-value total explicitly."
            elif code == "OVER_BUDGET":
                text = f"{message}. Should I raise the budget or drop an item?"
            else:
                text = f"I couldn't place the order: {message}"
            return {
                "final_text": text, "pending": None, "confirmed": False,
                "order_result": {}, "trace": trace, "error": code,
                "metrics": self._merge_metrics(
                    state.get("metrics"), node="order_node", tool_ms=order_tool_ms
                ),
            }
        order_id = order.get("order_id")
        cart_started = time.perf_counter()
        ok_cart, cart_after, _, trace = await self._call_tool_det(
            "view_cart", {}, turn, trace, call_id=f"call_cart_after_order_{turn}"
        )
        order_tool_ms += int((time.perf_counter() - cart_started) * 1000)
        order_metrics = self._merge_metrics(
            state.get("metrics"), node="order_node", tool_ms=order_tool_ms
        )
        if not (ok_cart and isinstance(cart_after, dict)):
            cart_after = {
                "items": [], "total": 0, "restaurant": None, "violations": [],
                "empty": True, "over_budget": False, "budget": None,
                "address": order.get("delivery_address") or pending.get("delivery_address"),
            }
            self._emit_event("cart_update", {"cart": cart_after})
        return {
            "final_text": (
                f"Order placed! Order id {order_id} from {order.get('restaurant_id')}, "
                f"total Rs {order.get('total')}, ETA {order.get('eta_minutes')} min."
            ),
            "order_result": order,
            "last_order_id": order_id,
            "pending": None,
            "confirmed": False,
            "cart": cart_after,
            "trace": trace,
            "error": None,
            "metrics": order_metrics,
        }

    def _after_order(self, state: AgentState) -> str:
        order = state.get("order_result") or {}
        return "tracking_node" if order.get("order_id") else END

    # --- tracking (deterministic, no LLM) ---------------------------------

    async def _tracking_node(self, state: AgentState) -> dict:
        turn = state.get("turn", 0)
        order_id = state.get("last_order_id")
        if not order_id:
            m = ORDER_ID_RE.search(state.get("user_message") or "")
            if m:
                order_id = m.group(0)
        if not order_id:
            return {
                "final_text": "Which order would you like to track? Please share the order id (ord_...).",
                "error": None,
            }
        track_started = time.perf_counter()
        ok, result, error, trace = await self._call_tool_det(
            "track_order", {"order_id": order_id}, turn, state.get("trace") or [],
            call_id=f"call_track_{turn}",
        )
        tracking_metrics = self._merge_metrics(
            state.get("metrics"), node="tracking_node",
            tool_ms=int((time.perf_counter() - track_started) * 1000),
        )
        if not ok:
            return {
                "final_text": f"I couldn't track {order_id}: {(error or {}).get('message', 'track failed')}",
                "trace": trace, "error": (error or {}).get("code"),
                "metrics": tracking_metrics,
            }
        status = result.get("status")
        event = {
            "type": "order_update",
            "order_id": order_id,
            "status": status,
            "previous_status": state.get("last_order_status"),
            "eta_minutes": result.get("eta_minutes"),
            "eta_remaining_minutes": result.get("eta_remaining_minutes"),
            "timeline": result.get("timeline"),
            "items": [
                {"dish_id": i.get("dish_id"), "name": i.get("name"), "qty": i.get("qty")}
                for i in (result.get("items") or [])
            ],
            "total": result.get("total"),
            "cancellable": status in ("PLACED", "ACCEPTED"),
        }
        events = list(state.get("events") or []) + [event]
        self._emit_event("order_update", event)
        return {
            "final_text": (
                f"Order {order_id} is {status}. ETA remaining {result.get('eta_remaining_minutes')} min."
            ),
            "events": events,
            "last_order_id": order_id,
            "last_order_status": status,
            "trace": trace,
            "error": None,
            "metrics": tracking_metrics,
        }

    # --- public API -------------------------------------------------------

    async def get_thread_state(self, thread_id: str = "default") -> dict:
        snap = await self._graph.aget_state({"configurable": {"thread_id": thread_id}})
        return dict(snap.values or {})

    async def get_thread_snapshot(self, thread_id: str = "default") -> dict:
        snap = await self._graph.aget_state({"configurable": {"thread_id": thread_id}})
        return {"values": dict(snap.values or {}), "next": list(snap.next or ())}

    async def run_turn(
        self,
        user_message: str,
        profile: dict | None = None,
        *,
        thread_id: str = "default",
        history: list[dict] | None = None,
        summary: str = "",
        turn: int | None = None,
        pending: dict | None = None,
    ) -> TurnResult:
        config = {"configurable": {"thread_id": thread_id}}
        snap = await self._graph.aget_state(config)
        vals = dict(snap.values or {})
        paused = "confirmation_node" in (snap.next or ())

        if history is not None:
            base_hist_in = list(history)
            base_summary_in = summary or ""
            base_turn = turn if turn is not None else (
                max((m.get("turn", -1) for m in base_hist_in), default=-1) + 1
            )
            base_profile = profile or vals.get("profile") or {}
            base_pending = pending if pending is not None else vals.get("pending")
        else:
            base_hist_in = list(vals.get("history") or [])
            base_summary_in = summary or vals.get("summary") or ""
            base_turn = turn if turn is not None else vals.get("next_turn", 0)
            base_profile = profile or vals.get("profile") or {}
            base_pending = pending if pending is not None else vals.get("pending")

        summary_trimmed, kept = trim_history(base_hist_in, base_summary_in, self.max_history_turns)

        if paused:
            prep = await self._router_step({
                "user_message": user_message,
                "profile": base_profile,
                "pending": base_pending,
                "base_history": kept,
                "history": kept,
                "summary": summary_trimmed,
                "turn": base_turn,
                "cart": vals.get("cart") or {},
                "trace": [],
                "llm_calls": 0,
                "metrics": dict(vals.get("metrics") or {}),
            })
            if prep.get("error") == "provider_unavailable":
                final_text = prep.get("final_text") or PROVIDER_FAILURE_MESSAGE
                user_msg = {"turn": base_turn, "role": "user", "content": user_message}
                assistant_msg = {"turn": base_turn, "role": "assistant", "content": final_text}
                new_history = kept + [user_msg, assistant_msg]
                await self._graph.aupdate_state(config, {
                    "history": new_history, "next_turn": base_turn + 1, "profile": base_profile,
                })
                return TurnResult(
                    final_text=final_text, trace=prep.get("trace") or [],
                    messages=[user_msg, assistant_msg], history=new_history,
                    summary=summary_trimmed, cart=prep.get("cart"), error="provider_unavailable",
                    error_code=prep.get("error_code"),
                    llm_calls=prep.get("llm_calls", 0), pending=base_pending,
                    metrics=prep.get("metrics") or {},
                    interrupted=True, route=prep.get("route"),
                )
            resume_payload = {
                "user_message": user_message,
                "turn": base_turn,
                "profile": base_profile,
                "base_history": kept,
                "summary": summary_trimmed,
                "cart": prep.get("cart") or {},
                "trace": prep.get("trace") or [],
                "llm_calls": prep.get("llm_calls", 0),
                "route": prep.get("route"),
                "affirmative": prep.get("affirmative", False),
                "needs_clarification": prep.get("needs_clarification", False),
                "text_budget": prep.get("text_budget"),
                "budget_repair_message": None,
                "budget_repair_attempts": 0,
                "budget_repair_pending": False,
                "metrics": prep.get("metrics") or {},
            }
            graph_result = await self._graph.ainvoke(Command(resume=resume_payload), config)
        else:
            initial: AgentState = {
                "user_message": user_message,
                "profile": base_profile,
                "history": kept,
                "base_history": kept,
                "summary": summary_trimmed,
                "turn": base_turn,
                "pending": base_pending,
                "cart": vals.get("cart") or {},
                "trace": [],
                "llm_calls": 0,
                "error": None,
                "error_code": None,
                "final_text": "",
                "route": None,
                "affirmative": False,
                "needs_clarification": False,
                "search_summary": "",
                "agent_texts": [],
                "cart_mutated": False,
                "verification_ok": False,
                "preview": {},
                "confirmed": False,
                "order_result": {},
                "events": [],
                "last_order_id": vals.get("last_order_id"),
                "last_order_status": vals.get("last_order_status"),
                "last_tool_calls": [],
                "seen_restaurant_ids": [],
                "seen_dish_ids": [],
                "text_budget": vals.get("text_budget"),
                "budget_repair_message": None,
                "budget_repair_attempts": 0,
                "budget_repair_pending": False,
                "metrics": dict(vals.get("metrics") or {}),
            }
            graph_result = await self._graph.ainvoke(initial, config)

        snap2 = await self._graph.aget_state(config)
        vals2 = dict(snap2.values or {})
        final_text = vals2.get("final_text") or "I'm sorry, I didn't get a response. Please try again."
        interrupt_payload = None
        if isinstance(graph_result, dict):
            interrupts = graph_result.get("__interrupt__") or []
            if interrupts:
                val = getattr(interrupts[-1], "value", None)
                if val is None and isinstance(interrupts[-1], dict):
                    val = interrupts[-1].get("value")
                if isinstance(val, dict):
                    interrupt_payload = val
        if interrupt_payload and interrupt_payload.get("stage") in ("high_value", "over_budget"):
            final_text = interrupt_payload.get("question") or final_text
        user_msg = {"turn": base_turn, "role": "user", "content": user_message}
        assistant_msg = {"turn": base_turn, "role": "assistant", "content": final_text}
        trace_out = list(vals2.get("trace") or [])
        llm_calls_out = vals2.get("llm_calls", 0)
        cart_out = vals2.get("cart")
        metrics_out = dict(vals2.get("metrics") or {})
        base_hist_final = list(vals2.get("base_history") or kept)
        new_history = base_hist_final + [user_msg, assistant_msg]
        await self._graph.aupdate_state(config, {
            "history": new_history,
            "next_turn": base_turn + 1,
            "profile": base_profile,
        })
        return TurnResult(
            final_text=final_text,
            trace=trace_out,
            messages=[user_msg, assistant_msg],
            history=new_history,
            summary=vals2.get("summary") or summary_trimmed,
            cart=cart_out,
            error=vals2.get("error"),
            error_code=vals2.get("error_code"),
            llm_calls=llm_calls_out,
            metrics=metrics_out,
            pending=vals2.get("pending"),
            events=list(vals2.get("events") or []),
            interrupted=bool(snap2.next),
            route=vals2.get("route"),
            last_order_id=vals2.get("last_order_id"),
        )
