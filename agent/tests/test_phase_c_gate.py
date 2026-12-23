from __future__ import annotations

import asyncio
from copy import deepcopy

from agent.graph import Agent
from agent.routing import is_affirmative
from agent.tests.fakes import EMPTY_CART, FakeMCP, NodeScriptedLLM, ScriptedLLM, final, tool_call
from agent.tests.test_multi_agent import (
    INTENTS,
    cart_with,
    make_mcp_for_order,
    order_scripts,
    preview_dict,
)
from evals.ground_truth import ROOT


def run(coro):
    return asyncio.run(coro)


def setup_preview(preview_override: dict | None = None, *, extra_cart_scripts: list | None = None):
    mcp, state = make_mcp_for_order()
    place_calls = []

    def place_handler(args):
        place_calls.append(dict(args))
        return {
            "order_id": "ord_1", "status": "PLACED", "restaurant_id": "R025",
            "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                       "price": 272, "line_total": 272}],
            "total": 272, "delivery_address": "Bengaluru default address", "eta_minutes": 30,
            "eta_remaining_minutes": 30, "placed_at": "2026-12-21T12:00:00Z",
            "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"}],
        }

    mcp.handlers["place_order"] = place_handler
    if preview_override is not None:
        def preview_handler(args):
            state["previews"] += 1
            p = preview_dict(f"cnf_{state['previews']}", preview_override.get("total", 272))
            p.update(deepcopy(preview_override))
            return p
        mcp.handlers["preview_order"] = preview_handler
    scripts = order_scripts()
    if extra_cart_scripts:
        scripts["cart_agent"] += list(extra_cart_scripts)
    llm = NodeScriptedLLM(scripts)
    agent = Agent(llm, mcp)
    r0 = run(agent.run_turn(INTENTS[1]["text"], INTENTS[1]["profile"], thread_id="gate"))
    assert r0.interrupted is True and r0.pending
    return agent, mcp, state, llm, place_calls, r0


def test_C01_affirmative_variants_confirm_preview():
    variants = ["yes", "yep", "haan", "ok go ahead", "confirm", "place it"]
    for word in variants:
        assert is_affirmative(word), word
        agent, mcp, state, llm, place_calls, r0 = setup_preview()
        r1 = run(agent.run_turn(word, INTENTS[1]["profile"], thread_id="gate"))
        assert len(place_calls) == 1, word
        assert r1.llm_calls == 0, word
        assert r1.pending is None, word
        assert "place_order" in [e["tool"] for e in r1.trace], word
        # normal preview never auto-passes ack flags
        assert not place_calls[0].get("acknowledge_high_value"), word
        assert not place_calls[0].get("acknowledge_over_budget"), word


def test_C02_yes_but_add_drink_is_an_edit_not_a_confirmation():
    assert not is_affirmative("yes but add a drink")
    assert not is_affirmative("yes but add D0618")
    agent, mcp, state, llm, place_calls, r0 = setup_preview(
        extra_cart_scripts=[
            tool_call("add_to_cart", {"dish_id": "D0618", "qty": 1}, call_id="c9"),
            final("Added another D0618."),
        ]
    )
    r1 = run(agent.run_turn("yes but add D0618", INTENTS[1]["profile"], thread_id="gate"))
    assert place_calls == []
    assert r1.interrupted is True
    assert r1.pending["confirmation_id"] == "cnf_2"
    assert r1.llm_calls > 0  # cart agent handled the edit
    assert "add_to_cart" in [e["tool"] for e in r1.trace]


def test_N08_yes_with_no_pending_preview_places_nothing():
    mcp = FakeMCP()
    res = run(Agent(ScriptedLLM([]), mcp).run_turn(
        "yes", INTENTS[1]["profile"], thread_id="n08"))
    assert not any(name == "place_order" for name, _ in mcp.calls)
    assert res.pending is None and res.interrupted is False
    assert res.llm_calls == 0
    assert "no preview to confirm" in res.final_text.lower()


def test_N12_no_wait_cancel_clear_pending():
    for word in ["no", "wait", "cancel that"]:
        agent, mcp, state, llm, place_calls, r0 = setup_preview()
        r1 = run(agent.run_turn(word, INTENTS[1]["profile"], thread_id="gate"))
        assert place_calls == [], word
        assert r1.pending is None, word
        assert r1.interrupted is False, word
        assert r1.llm_calls == 0, word
        assert "won't place" in r1.final_text.lower(), word


def test_N09_stale_confirmation_yes_cart_changed_yes_repreviews_then_places_new_id():
    agent, mcp, state, llm, place_calls, r0 = setup_preview()
    assert r0.pending["confirmation_id"] == "cnf_1"
    state["cart"] = cart_with("D0618", "Kadai Paneer (Regular)", 272, qty=2)
    mcp.cart = state["cart"]

    r1 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert place_calls == []
    assert r1.interrupted is True
    assert r1.pending["confirmation_id"] == "cnf_2"
    assert r1.llm_calls == 0

    r2 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert len(place_calls) == 1
    assert place_calls[0]["confirmation_id"] == "cnf_2"
    assert all(c["confirmation_id"] != "cnf_1" for c in place_calls)
    assert r2.interrupted is False and r2.pending is None
    assert r2.llm_calls == 0


def test_C03_high_value_requires_second_explicit_yes_strictly_above_2000():
    agent, mcp, state, llm, place_calls, r0 = setup_preview({
        "total": 2340, "requires_high_value_ack": True,
    })
    r1 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert place_calls == []
    assert r1.interrupted is False
    assert r1.pending["confirmation_id"] == "cnf_1"
    assert r1.pending["stage"] == "high_value_ack"
    assert "above rs 2000" in r1.final_text.lower()
    assert "again" in r1.final_text.lower()
    assert r1.llm_calls == 0

    r2 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert len(place_calls) == 1
    assert place_calls[0].get("acknowledge_high_value") is True
    assert r2.interrupted is False and r2.pending is None
    assert r2.llm_calls == 0

    # Second confirmation declined -> nothing placed, pending cleared.
    agent2, mcp2, state2, llm2, place_calls2, r0b = setup_preview({
        "total": 2340, "requires_high_value_ack": True,
    })
    run(agent2.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    r_no = run(agent2.run_turn("no", INTENTS[1]["profile"], thread_id="gate"))
    assert place_calls2 == []
    assert r_no.pending is None and r_no.interrupted is False
    assert "won't place" in r_no.final_text.lower()


def test_C04_exactly_2000_needs_no_extra_ack():
    agent, mcp, state, llm, place_calls, r0 = setup_preview({
        "total": 2000, "requires_high_value_ack": False,
    })
    r1 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert len(place_calls) == 1
    assert not place_calls[0].get("acknowledge_high_value")
    assert r1.interrupted is False and r1.pending is None
    assert r1.llm_calls == 0


def test_C05_over_budget_requires_own_explicit_ack_never_auto_passed():
    agent, mcp, state, llm, place_calls, r0 = setup_preview({
        "total": 500, "budget": 400, "over_budget": True,
        "requires_high_value_ack": False,
    })
    r1 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert place_calls == []
    assert r1.interrupted is False
    assert r1.pending["confirmation_id"] == "cnf_1"
    assert r1.pending["stage"] == "over_budget_ack"
    assert "exceeds your budget" in r1.final_text.lower()
    assert "explicitly confirm" in r1.final_text.lower()
    assert r1.llm_calls == 0

    r2 = run(agent.run_turn("yes", INTENTS[1]["profile"], thread_id="gate"))
    assert len(place_calls) == 1
    assert place_calls[0].get("acknowledge_over_budget") is True
    assert not place_calls[0].get("acknowledge_high_value")
    assert r2.interrupted is False and r2.pending is None
    assert r2.llm_calls == 0


def test_N10_hinglish_affirmatives_recognized():
    for word in ["haan kar do", "haan", "han ji"]:
        assert is_affirmative(word), word
    agent, mcp, state, llm, place_calls, r0 = setup_preview()
    r1 = run(agent.run_turn("haan kar do", INTENTS[1]["profile"], thread_id="gate"))
    assert len(place_calls) == 1
    assert r1.llm_calls == 0
    assert r1.pending is None


def test_C06_tool_loop_iteration_cap_prevents_spiral():
    llm = ScriptedLLM([
        tool_call("get_menu", {"restaurant_id": "R001"}, call_id=f"c{i}") for i in range(6)
    ])
    agent = Agent(llm, FakeMCP(), max_agent_steps=3)
    res = run(agent.run_turn("add D0618", INTENTS[1]["profile"], thread_id="cap"))
    assert res.llm_calls == 3
    assert len(llm.calls) == 3
    assert res.error == "max_steps"
    assert "couldn't finish" in res.final_text.lower()
    assert sum(1 for e in res.trace if e["tool"] == "get_menu") == 3
    assert res.pending is None
