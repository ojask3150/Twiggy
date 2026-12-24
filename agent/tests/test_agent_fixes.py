from __future__ import annotations

import asyncio
from copy import deepcopy

from agent.graph import Agent
from agent.prompts import compact_tool_result
from agent.routing import classify_regex, parse_text_budget
from agent.tests.fakes import EMPTY_CART, FakeMCP, NodeScriptedLLM, ScriptedLLM, final, tool_call

PROFILE = {"diet": "veg", "allergens": [], "city": "Bengaluru"}


def run(coro):
    return asyncio.run(coro)


def _search_result(rid="R001", dish_id="D0001"):
    return {
        "restaurants": [{
            "id": rid, "name": "Chaat Hub 1", "city": "Bengaluru", "cuisine": "South Indian",
            "is_open": True, "rating": 4.7, "eta_minutes": 20, "matching_dishes_count": 1,
            "sample_matching_dishes": [{
                "id": dish_id, "name": "Mysore Masala Dosa", "price": 343,
                "spice_level": 4, "veg_type": "veg", "allergens": [], "eta_minutes": 20,
                "prep_minutes": 10,
            }],
        }],
        "total": 1,
    }


def _menu_result(rid="R001"):
    return {
        "restaurant": {"id": rid, "name": "Chaat Hub 1", "city": "Bengaluru",
                       "cuisine": "South Indian", "is_open": True},
        "dishes": [
            {"id": "D0001", "name": "Mysore Masala Dosa", "price": 343, "spice_level": 4,
             "veg_type": "veg", "allergens": [], "blocked": False, "prep_minutes": 10},
            {"id": "D0003", "name": "Rava Upma", "price": 343, "spice_level": 1,
             "veg_type": "veg", "allergens": ["gluten", "tree_nut"], "blocked": True,
             "prep_minutes": 12},
        ],
        "count": 2,
    }


def test_cuisine_only_requests_route_to_search_not_clarifier():
    for cuisine in ("Healthy", "Seafood", "Street Food", "South Indian", "North Indian"):
        route, _, needs_clarification = classify_regex(f"order {cuisine} food")
        assert route == "order" and needs_clarification is False, cuisine
    route, _, needs = classify_regex("something nice")
    assert route == "order" and needs is True


def test_missing_cuisine_prompts_do_not_auto_substitute():
    from agent.prompts import build_system_prompt
    search = build_system_prompt(PROFILE, {}, node="search_agent")
    cart = build_system_prompt(PROFILE, {}, node="cart_agent")
    assert "do NOT add or preview a substitute on your own" in search
    assert "do NOT substitute another cuisine" in cart
    assert "every word of the final reply must be English" in search
    assert search.find("NODE: search_agent") < search.find("Match the user's language exactly")


def test_invalid_restaurant_id_rejected_without_mcp_call_and_valid_retry_works():
    mcp = FakeMCP(handlers={
        "search_restaurants": lambda args: _search_result(),
        "get_menu": lambda args: _menu_result(),
    })
    llm = NodeScriptedLLM({
        "search_agent": [
            tool_call("search_restaurants", {"cuisine": "South Indian"}, call_id="s1"),
            tool_call("get_menu", {"restaurant_id": "R02"}, call_id="bad"),
            tool_call("get_menu", {"restaurant_id": "R001"}, call_id="good"),
            final("Recommendation ready."),
        ],
    })
    res = run(Agent(llm, mcp).run_turn("order South Indian lunch", PROFILE, thread_id="bad-id"))
    assert not any(name == "get_menu" and args.get("restaurant_id") == "R02"
                   for name, args in mcp.calls)
    bad = [e for e in res.trace if e["call_id"] == "bad"][0]
    assert bad["ok"] is False and bad["error"]["code"] == "VALIDATION_ERROR"
    assert "R02" in bad["error"]["message"]
    good = [e for e in res.trace if e["call_id"] == "good"][0]
    assert good["ok"] is True


def test_unseen_dish_id_rejected_in_cart_agent():
    mcp = FakeMCP(handlers={"search_restaurants": lambda args: _search_result()})
    llm = NodeScriptedLLM({
        "search_agent": [final("Try D9999 from R001.")],
        "cart_agent": [
            tool_call("add_to_cart", {"dish_id": "D9999", "qty": 1}, call_id="c1"),
            final("Could not add."),
        ],
    })
    res = run(Agent(llm, mcp).run_turn("order South Indian lunch", PROFILE, thread_id="bad-dish"))
    assert not any(name == "add_to_cart" for name, _ in mcp.calls)
    entry = [e for e in res.trace if e["call_id"] == "c1"][0]
    assert entry["ok"] is False and entry["error"]["code"] == "VALIDATION_ERROR"


def test_repeated_get_menu_same_restaurant_is_served_from_cache():
    mcp = FakeMCP(handlers={
        "search_restaurants": lambda args: _search_result(),
        "get_menu": lambda args: _menu_result(),
    })
    llm = NodeScriptedLLM({
        "search_agent": [
            tool_call("search_restaurants", {"cuisine": "South Indian"}, call_id="s1"),
            tool_call("get_menu", {"restaurant_id": "R001"}, call_id="m1"),
            tool_call("get_menu", {"restaurant_id": "R001", "query": "Rava"}, call_id="m2"),
            final("Recommendation ready."),
        ],
    })
    run(Agent(llm, mcp).run_turn("order South Indian lunch", PROFILE, thread_id="cache"))
    assert sum(1 for name, _ in mcp.calls if name == "get_menu") == 1
    tool_msgs = [m for m in llm.calls[-1]["messages"] if m["role"] == "tool"]
    assert any("cached_from_earlier_in_turn" in m["content"] for m in tool_msgs)


def test_empty_search_retries_once_without_query():
    calls = []

    def search(args):
        calls.append(dict(args))
        if args.get("query"):
            return {"restaurants": [], "total": 0,
                    "hint": "Chennai has dishes matching 'egg fried rice' but none is safe for your profile: every 'egg fried rice' contains egg."}
        return _search_result()

    mcp = FakeMCP(handlers={"search_restaurants": search})
    llm = NodeScriptedLLM({
        "search_agent": [
            tool_call("search_restaurants", {"query": "egg fried rice", "city": "Chennai"}, call_id="q1"),
            final("Every egg fried rice dish contains egg, so I cannot add it. Try Idli Sambar instead."),
        ],
    })
    res = run(Agent(llm, mcp).run_turn("egg fried rice please", PROFILE, thread_id="retry"))
    assert len(calls) == 2 and calls[1] == {"city": "Chennai"}
    assert [e["tool"] for e in res.trace].count("search_restaurants") == 2
    tool_msg = [m for m in llm.calls[-1]["messages"] if m["role"] == "tool"][0]
    assert "retry_after_empty" in tool_msg["content"]
    assert "contains egg" in tool_msg["content"]


def test_compact_results_show_counts_and_city_cuisine_summary():
    compact = compact_tool_result("search_restaurants", _search_result())
    assert compact["showing"] == "showing 1 of 1"
    assert compact["city_cuisine_summary"] == "Bengaluru: South Indian"
    menu = compact_tool_result("get_menu", _menu_result())
    assert menu["showing"] == "showing 2 of 2"


def test_parse_text_budget_english_hinglish_and_absent():
    cases = {
        "order something spicy under 300": 300,
        "dinner within ₹350": 350,
        "300 ke andar chahiye": 300,
        "budget <= 350": 350,
        "₹150 se kam": 150,
        "budget 400": 400,
        "chicken biryani for two": None,
        "order 10 paneer biryanis for the office": None,
        "jain food, gluten free": None,
    }
    for text, expected in cases.items():
        assert parse_text_budget(text) == expected, text


def _budget_mcp(qty_handler):
    state = {"cart": deepcopy(EMPTY_CART), "previews": []}

    def add_handler(args):
        state["cart"] = qty_handler(args)
        return deepcopy(state["cart"])

    def preview_handler(args):
        state["previews"].append(dict(args))
        return {
            "confirmation_id": "cnf_1", "expires_at": "2026-12-21T12:10:00Z",
            "restaurant": {"id": "R025", "name": "Tadka Junction 25", "city": "Bengaluru",
                           "cuisine": "North Indian", "is_open": True},
            "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": 1,
                       "price": 272, "line_total": 272}],
            "total": 272, "eta_minutes": 30, "delivery_address": "Bengaluru default address",
            "requires_high_value_ack": False, "over_budget": False, "budget": None,
        }

    mcp = FakeMCP(handlers={
        "search_restaurants": lambda args: _search_result("R025", "D0618"),
        "get_menu": lambda args: {
            "restaurant": {"id": "R025", "name": "Tadka Junction 25", "city": "Bengaluru",
                           "cuisine": "North Indian", "is_open": True},
            "dishes": [{"id": "D0618", "name": "Kadai Paneer (Regular)", "price": 272,
                        "spice_level": 4, "prep_minutes": 10, "veg_type": "veg",
                        "allergens": [], "blocked": False}],
            "count": 1,
        },
        "add_to_cart": add_handler,
        "preview_order": preview_handler,
    })
    mcp.cart = state["cart"]
    mcp.handlers["view_cart"] = lambda args: deepcopy(state["cart"])
    return mcp, state


def _cart_items(price=272, qty=1):
    return {
        "items": [{"dish_id": "D0618", "name": "Kadai Paneer (Regular)", "qty": qty,
                   "price": price, "line_total": price * qty, "veg_type": "veg",
                   "spice_level": 4, "allergens": [], "prep_minutes": 10,
                   "restaurant_id": "R025"}],
        "total": price * qty,
        "restaurant": {"id": "R025", "name": "Tadka Junction 25", "city": "Bengaluru",
                       "cuisine": "North Indian", "is_open": True},
        "violations": [], "empty": False, "over_budget": False, "budget": None,
        "address": "Bengaluru default address",
    }


def _budget_scripts(qty):
    return {
        "search_agent": [
            tool_call("search_restaurants", {"veg": True, "max_price": 300}, call_id="s1"),
            tool_call("get_menu", {"restaurant_id": "R025"}, call_id="s2"),
            final("Recommend D0618."),
        ],
        "cart_agent": [
            tool_call("add_to_cart", {"dish_id": "D0618", "qty": qty}, call_id="c1"),
            final("Cannot adjust cart."),
        ],
    }


def test_text_budget_over_never_previews_or_places():
    mcp, state = _budget_mcp(lambda args: _cart_items(272, args.get("qty", 1)))
    llm = NodeScriptedLLM(_budget_scripts(2))
    res = run(Agent(llm, mcp).run_turn("vegetarian dinner under 300", PROFILE, thread_id="b-over"))
    assert state["previews"] == []
    assert not any(name == "place_order" for name, _ in mcp.calls)
    assert "preview_order" not in [e["tool"] for e in res.trace]
    assert "544" in res.final_text and "300" in res.final_text
    assert res.final_text.count("?") <= 1


def test_text_budget_equal_allowed_and_passed_as_override():
    mcp, state = _budget_mcp(lambda args: _cart_items(272, args.get("qty", 1)))
    res = run(Agent(NodeScriptedLLM(_budget_scripts(1)), mcp).run_turn(
        "dinner 272 ke andar", PROFILE, thread_id="b-eq"))
    assert state["previews"] == [{"budget_override": 272}]
    assert res.pending and res.pending["confirmation_id"] == "cnf_1"


def test_no_text_budget_means_no_override():
    mcp, state = _budget_mcp(lambda args: _cart_items(272, args.get("qty", 1)))
    run(Agent(NodeScriptedLLM(_budget_scripts(1)), mcp).run_turn(
        "vegetarian dinner please", PROFILE, thread_id="b-none"))
    assert state["previews"] == [{}]


def test_absent_cuisine_replies_immediately_without_further_searches():
    calls = []

    def search(args):
        calls.append(dict(args))
        if args.get("query"):
            return {"restaurants": [], "total": 0,
                    "hint": "No restaurants match all filters. Try relaxing price, rating, ETA or cuisine filters."}
        return {"restaurants": [], "total": 0,
                "hint": ("Pune has no Biryani restaurants. Cuisines available in Pune: "
                         "Chinese, Desserts, North Indian, South Indian, Street Food. "
                         "Try one of these or change city.")}

    mcp = FakeMCP(handlers={"search_restaurants": search})
    llm = NodeScriptedLLM({
        "search_agent": [
            tool_call("search_restaurants", {"query": "chicken biryani", "city": "Pune"}, call_id="q1"),
        ],
    })
    res = run(Agent(llm, mcp).run_turn("chicken biryani for two", PROFILE, thread_id="absent"))
    assert calls == [{"query": "chicken biryani", "city": "Pune"},
                     {"cuisine": "Biryani", "city": "Pune"}]
    assert len(llm.calls) == 1
    assert "Pune has no Biryani restaurants" in res.final_text
    assert "Cuisines available in Pune" in res.final_text and "?" in res.final_text
    assert not any(name in ("get_menu", "add_to_cart", "preview_order", "place_order")
                   for name, _ in mcp.calls)


def test_max_steps_fallback_summarises_findings_and_asks():
    mcp = FakeMCP(handlers={"search_restaurants": lambda args: {
        "restaurants": [{"id": "R001", "name": "Chai Point", "cuisine": "Street Food"}],
        "total": 1,
    }})
    llm = ScriptedLLM([
        tool_call("search_restaurants", {"city": "Bengaluru"}, call_id="s1"),
    ])
    res = run(Agent(llm, mcp, max_agent_steps=1).run_turn(
        "order snacks", PROFILE, thread_id="max-steps"))
    assert res.error == "max_steps"
    assert "Chai Point" in res.final_text
    assert "Which one" in res.final_text and "?" in res.final_text
    assert "couldn't finish" in res.final_text.lower()


def test_metrics_capture_llm_tool_and_node_totals():
    mcp, state = _budget_mcp(lambda args: _cart_items(272, args.get("qty", 1)))
    res = run(Agent(NodeScriptedLLM(_budget_scripts(1)), mcp).run_turn(
        "dinner 272 ke andar", PROFILE, thread_id="metrics"))
    m = res.metrics
    assert m["llm_calls"] == 5  # search_agent 3 + cart_agent 2
    assert "llm_ms" in m and "tool_ms" in m
    assert m["nodes"]["search_agent"]["llm_calls"] == 3
    assert m["nodes"]["cart_agent"]["llm_calls"] == 2
    assert m["nodes"]["search_agent"]["tool_ms"] >= 0
    assert state["previews"] == [{"budget_override": 272}]
