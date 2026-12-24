from __future__ import annotations

import asyncio
import json
from copy import deepcopy

from agent.checkpoint import make_memory_checkpointer, normalize_postgres_url
from agent.graph import Agent, NODE_TOOLS
from agent.tests.fakes import EMPTY_CART, FakeMCP, NodeScriptedLLM, ScriptedLLM, final, tool_call
from evals.ground_truth import ROOT

INTENTS = {i["id"]: i for i in json.loads((ROOT / "data" / "intents.json").read_text(encoding="utf-8"))}


def run(coro):
    return asyncio.run(coro)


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


def order_dict(order_id="ord_1"):
    return {
        "order_id": order_id, "status": "PLACED", "restaurant_id": "R025",
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                   "price": 272, "line_total": 272}],
        "total": 272, "delivery_address": "Bengaluru default address", "eta_minutes": 30,
        "eta_remaining_minutes": 30, "placed_at": "2026-12-21T12:00:00Z",
        "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"}],
    }


def track_dict(order_id="ord_1", status="PREPARING"):
    return {
        "order_id": order_id, "status": status, "restaurant_id": "R025",
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                   "price": 272, "line_total": 272}],
        "total": 272, "delivery_address": "Bengaluru default address", "eta_minutes": 30,
        "eta_remaining_minutes": 20, "placed_at": "2026-12-21T12:00:00Z",
        "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"},
                     {"status": "ACCEPTED", "at": "2026-12-21T12:01:00Z"},
                     {"status": "PREPARING", "at": "2026-12-21T12:02:00Z"}],
    }


def make_mcp_for_order():
    state = {"cart": deepcopy(EMPTY_CART), "previews": 0}

    def add_handler(args):
        state["cart"] = cart_with("D0618", "Kadai Paneer (Regular)", 272,
                                  qty=args.get("qty", 1))
        return deepcopy(state["cart"])

    def preview_handler(args):
        state["previews"] += 1
        return preview_dict(f"cnf_{state['previews']}", state["cart"].get("total", 272))

    def place_handler(args):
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
        "track_order": lambda args: track_dict(args.get("order_id", "ord_1")),
    })
    mcp.cart = state["cart"]
    mcp.handlers["view_cart"] = lambda args: deepcopy(state["cart"])
    return mcp, state


def order_scripts():
    return {
        "search_agent": [
            tool_call("search_restaurants", {"veg": True, "max_price": 300}, call_id="s1"),
            tool_call("get_menu", {"restaurant_id": "R025"}, call_id="s2"),
            final("Found Kadai Paneer D0618."),
        ],
        "cart_agent": [
            tool_call("add_to_cart", {"dish_id": "D0618", "qty": 1}, call_id="c1"),
            final("Added D0618."),
        ],
    }


def test_per_node_full_order_resume_and_average_llm_calls():
    intent = INTENTS[1]
    mcp, _ = make_mcp_for_order()
    llm = NodeScriptedLLM(order_scripts())
    agent = Agent(llm, mcp)
    r0 = run(agent.run_turn(intent["text"], intent["profile"], thread_id="s1"))
    assert r0.interrupted is True
    assert r0.pending["confirmation_id"] == "cnf_1"
    assert [e["tool"] for e in r0.trace] == [
        "view_cart", "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order"
    ]
    assert r0.llm_calls == 5  # search_agent 3 + cart_agent 2
    assert "Place this order?" in r0.final_text
    assert not any(name == "place_order" for name, _ in mcp.calls)

    # Resume: router fast path + confirmation + order + tracking are all deterministic.
    r1 = run(agent.run_turn("yes", intent["profile"], thread_id="s1"))
    assert r1.interrupted is False
    assert r1.llm_calls == 0
    assert [e["tool"] for e in r1.trace] == ["view_cart", "place_order", "view_cart", "track_order"]
    assert r1.cart["total"] == 0 and r1.cart["items"] == []
    assert sum(1 for name, _ in mcp.calls if name == "place_order") == 1
    assert r1.pending is None
    assert len(r1.events) == 1 and r1.events[0]["type"] == "order_update"
    assert r1.events[0]["status"] == "PREPARING"
    assert "ord_1" in r1.final_text and "PREPARING" in r1.final_text

    # Measured average across this 2-turn order conversation.
    avg_llm_calls = (r0.llm_calls + r1.llm_calls) / 2
    assert avg_llm_calls == 2.5


def test_hijacked_search_and_cart_nodes_cannot_call_place_order():
    assert NODE_TOOLS["order_node"] == frozenset({"place_order"})
    for node, tools in NODE_TOOLS.items():
        if node != "order_node":
            assert "place_order" not in tools, node

    # Search node tries to call place_order anyway.
    mcp1 = FakeMCP()
    llm1 = NodeScriptedLLM({
        "search_agent": [
            tool_call("place_order", {"confirmation_id": "cnf_hack"}, call_id="h1"),
            final("done"),
        ],
    })
    r1 = run(Agent(llm1, mcp1).run_turn("order spicy dosa", INTENTS[1]["profile"], thread_id="h1"))
    assert not any(name == "place_order" for name, _ in mcp1.calls)
    err = [e for e in r1.trace if e["tool"] == "place_order"][0]
    assert err["ok"] is False and err["error"]["code"] == "TOOL_NOT_ALLOWED"
    assert {t["function"]["name"] for t in llm1.calls[0]["tools"]} == {
        "search_restaurants", "get_menu"
    }
    assert r1.pending is None

    # Cart node tries to call place_order anyway.
    mcp2 = FakeMCP()
    llm2 = NodeScriptedLLM({
        "cart_agent": [
            tool_call("place_order", {"confirmation_id": "cnf_hack"}, call_id="h2"),
            final("done"),
        ],
    })
    r2 = run(Agent(llm2, mcp2).run_turn("add D0618", INTENTS[1]["profile"], thread_id="h2"))
    assert not any(name == "place_order" for name, _ in mcp2.calls)
    err2 = [e for e in r2.trace if e["tool"] == "place_order"][0]
    assert err2["ok"] is False and err2["error"]["code"] == "TOOL_NOT_ALLOWED"
    assert {t["function"]["name"] for t in llm2.calls[0]["tools"]} == {
        "add_to_cart", "view_cart", "get_menu"
    }
    assert r2.pending is None


def test_stale_confirmation_re_previews_without_placing():
    intent = INTENTS[1]
    mcp, state = make_mcp_for_order()
    llm = NodeScriptedLLM(order_scripts())
    agent = Agent(llm, mcp)
    r0 = run(agent.run_turn(intent["text"], intent["profile"], thread_id="stale"))
    assert r0.pending["confirmation_id"] == "cnf_1"
    # Cart changes after the preview, before the user says yes.
    state["cart"] = cart_with("D0618", "Kadai Paneer (Regular)", 272, qty=2)
    mcp.cart = state["cart"]

    r1 = run(agent.run_turn("yes", intent["profile"], thread_id="stale"))
    assert not any(name == "place_order" for name, _ in mcp.calls)
    assert r1.interrupted is True
    assert r1.pending["confirmation_id"] == "cnf_2"
    assert r1.llm_calls == 0
    assert [e["tool"] for e in r1.trace] == ["view_cart", "view_cart", "preview_order"]
    assert "Place this order?" in r1.final_text


def test_edit_at_confirmation_is_not_an_affirmative_confirm():
    intent = INTENTS[1]
    mcp, _ = make_mcp_for_order()
    scripts = order_scripts()
    scripts["cart_agent"] += [
        tool_call("add_to_cart", {"dish_id": "D0618", "qty": 1}, call_id="c9"),
        final("Added another D0618."),
    ]
    llm = NodeScriptedLLM(scripts)
    agent = Agent(llm, mcp)
    run(agent.run_turn(intent["text"], intent["profile"], thread_id="edit"))
    r1 = run(agent.run_turn("yes but add D0618", intent["profile"], thread_id="edit"))
    assert not any(name == "place_order" for name, _ in mcp.calls)
    assert r1.interrupted is True
    assert r1.pending["confirmation_id"] == "cnf_2"
    assert r1.trace[0]["tool"] == "view_cart"


def test_checkpointer_restores_pending_and_cart_across_agent_instances():
    intent = INTENTS[1]
    mcp, _ = make_mcp_for_order()
    saver = make_memory_checkpointer()
    agent1 = Agent(NodeScriptedLLM(order_scripts()), mcp, checkpointer=saver)
    r0 = run(agent1.run_turn(intent["text"], intent["profile"], thread_id="persist"))
    assert r0.pending["confirmation_id"] == "cnf_1"

    # Simulated browser refresh: new Agent instance, same checkpointer + thread_id.
    agent2 = Agent(ScriptedLLM([]), mcp, checkpointer=saver)
    saved = run(agent2.get_thread_state("persist"))
    assert saved["pending"]["confirmation_id"] == "cnf_1"
    assert saved["cart"]["items"][0]["dish_id"] == "D0618"

    r1 = run(agent2.run_turn("yes", intent["profile"], thread_id="persist"))
    assert r1.llm_calls == 0  # no LLM needed to resume and place
    assert r1.interrupted is False
    assert sum(1 for name, _ in mcp.calls if name == "place_order") == 1
    assert len(r1.history) == 4


def test_deterministic_nodes_zero_llm_router_edge_case_and_cancel():
    # Tracking turn: deterministic, zero LLM calls.
    mcp = FakeMCP(handlers={"track_order": lambda args: track_dict(args["order_id"])})
    r_track = run(Agent(ScriptedLLM([]), mcp).run_turn(
        "track ord_abc", INTENTS[1]["profile"], thread_id="t1"))
    assert r_track.llm_calls == 0
    assert [e["tool"] for e in r_track.trace] == ["view_cart", "track_order"]
    assert r_track.events[0]["type"] == "order_update"

    # Off-topic turn: deterministic decline, zero LLM calls.
    r_other = run(Agent(ScriptedLLM([]), FakeMCP()).run_turn(
        "write me a poem", INTENTS[1]["profile"], thread_id="t2"))
    assert r_other.llm_calls == 0
    assert "Twiggy food ordering" in r_other.final_text

    # Regex miss -> router LLM classifier (no tools).
    llm = ScriptedLLM([final("other")])
    r_edge = run(Agent(llm, FakeMCP()).run_turn(
        "blorptastic", INTENTS[1]["profile"], thread_id="t3"))
    assert r_edge.llm_calls == 1
    assert llm.calls[0]["tools"] == []
    assert "Twiggy food ordering" in r_edge.final_text

    # Negative reply at confirmation clears pending with zero LLM calls.
    mcp2, _ = make_mcp_for_order()
    agent = Agent(NodeScriptedLLM(order_scripts()), mcp2)
    run(agent.run_turn(INTENTS[1]["text"], INTENTS[1]["profile"], thread_id="t4"))
    r_no = run(agent.run_turn("no", INTENTS[1]["profile"], thread_id="t4"))
    assert r_no.llm_calls == 0
    assert r_no.pending is None and r_no.interrupted is False
    assert "won't place" in r_no.final_text
    assert not any(name == "place_order" for name, _ in mcp2.calls)


def test_verifier_blocks_preview_on_closed_restaurant_and_violations():
    mcp = FakeMCP(handlers={"preview_order": lambda args: preview_dict("should_not_happen")})

    def add_handler(args):
        bad = cart_with()
        bad["restaurant"]["is_open"] = False
        bad["violations"] = [{"code": "ALLERGEN_CONFLICT", "dish_id": "D0618",
                              "reason": "contains peanut"}]
        mcp.cart = bad
        return deepcopy(bad)

    mcp.handlers["add_to_cart"] = add_handler
    llm = ScriptedLLM([
        tool_call("add_to_cart", {"dish_id": "D0618", "qty": 1}, call_id="c1"),
        final("Added D0618."),
    ])
    res = run(Agent(llm, mcp).run_turn("add D0618", INTENTS[1]["profile"], thread_id="v1"))
    assert res.interrupted is False and res.pending is None
    assert not any(name == "preview_order" for name, _ in mcp.calls)
    assert "contains peanut" in res.final_text and "closed" in res.final_text
    assert [e["tool"] for e in res.trace] == ["view_cart", "add_to_cart", "view_cart"]


def test_postgres_url_normalization_helper():
    assert normalize_postgres_url("postgresql+psycopg://u:p@h/db") == "postgresql://u:p@h/db"
    assert normalize_postgres_url("postgresql://u:p@h/db") == "postgresql://u:p@h/db"
    assert normalize_postgres_url("postgres://u:p@h/db") == "postgresql://u:p@h/db"
