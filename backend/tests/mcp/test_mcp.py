import asyncio
import json

import httpx
import pytest
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

TOOLS = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order",
         "place_order", "track_order", "cancel_order"]


def _tok(base, **profile):
    body = {"diet": "nonveg", "allergens": [], "city": "Bengaluru"}
    body.update(profile)
    r = httpx.post(f"{base}/api/eval/token", json=body)
    assert r.status_code == 200, r.text
    return r.json()["token"]


async def _call(base, token, tool, args=None):
    async with streamablehttp_client(f"{base}/mcp", headers={"Authorization": f"Bearer {token}"}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            return await s.call_tool(tool, args or {})


def call(base, token, tool, args=None):
    return asyncio.run(_call(base, token, tool, args))


def payload(res):
    if res.structuredContent and "result" in res.structuredContent and len(res.structuredContent) == 1:
        return res.structuredContent["result"]
    return res.structuredContent or {}


def err_code(res):
    assert res.isError
    text = res.content[0].text
    try:
        return json.loads(text)["error"]["code"]
    except Exception:
        for code in ["AUTH_REQUIRED", "AUTH_INVALID", "NOT_FOUND", "VALIDATION_ERROR", "ALLERGEN_CONFLICT",
                     "DIET_CONFLICT", "RESTAURANT_CLOSED", "DISH_UNAVAILABLE", "DIFFERENT_RESTAURANT",
                     "EMPTY_CART", "CONFIRMATION_REQUIRED", "CONFIRMATION_INVALID", "CONFIRMATION_EXPIRED",
                     "CONFIRMATION_USED", "CART_CHANGED", "HIGH_VALUE_ACK_REQUIRED", "OVER_BUDGET",
                     "CANNOT_CANCEL", "RATE_LIMITED"]:
            if code in text:
                return code
        raise AssertionError(text)


def test_a01_mcp_no_auth(live_server):
    r = httpx.post(f"{live_server}/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "AUTH_REQUIRED"


def test_a02_mcp_bad_auth(live_server):
    r = httpx.post(f"{live_server}/mcp", headers={"Authorization": "Basic xyz"},
                   json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "AUTH_INVALID"
    r = httpx.post(f"{live_server}/mcp", headers={"Authorization": "Bearer bogus"},
                   json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "AUTH_INVALID"


def test_m01_m02_m07_tools_schemas_annotations(live_server):
    tok = _tok(live_server)

    async def go():
        async with streamablehttp_client(f"{live_server}/mcp", headers={"Authorization": f"Bearer {tok}"}) as (r, w, _):
            async with ClientSession(r, w) as s:
                await s.initialize()
                return await s.list_tools()
    tools = asyncio.run(go()).tools
    names = [t.name for t in tools]
    assert sorted(names) == sorted(TOOLS)
    by = {t.name: t for t in tools}
    for t in tools:
        assert t.inputSchema and t.outputSchema
        assert "user_id" not in t.inputSchema.get("properties", {})
    assert by["place_order"].annotations.destructiveHint is True
    assert by["cancel_order"].annotations.destructiveHint is True
    assert by["search_restaurants"].annotations.readOnlyHint is True
    assert by["view_cart"].annotations.readOnlyHint is True


def test_e10_token_rest_and_mcp(live_server):
    tok = _tok(live_server, diet="veg", city="Bengaluru")
    r = httpx.get(f"{live_server}/api/profile", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200 and r.json()["diet"] == "veg"
    res = call(live_server, tok, "search_restaurants", {"limit": 2})
    assert not res.isError
    assert payload(res)["total"] > 0


def test_full_order_flow_via_mcp(live_server):
    tok = _tok(live_server, diet="veg", allergens=["peanut"], city="Bengaluru")
    res = call(live_server, tok, "search_restaurants", {"cuisine": "South Indian", "limit": 5})
    assert not res.isError
    assert payload(res)["total"] > 0
    res = call(live_server, tok, "get_menu", {"restaurant_id": "R001"})
    assert not res.isError
    menu = payload(res)
    dish = next(d for d in menu["dishes"] if not d["blocked"])
    res = call(live_server, tok, "add_to_cart", {"dish_id": dish["id"], "qty": 1})
    assert not res.isError
    res = call(live_server, tok, "view_cart")
    assert not res.isError and payload(res)["total"] == dish["price"]
    res = call(live_server, tok, "preview_order")
    assert not res.isError
    p = payload(res)
    assert p["confirmation_id"].startswith("cnf_")
    res = call(live_server, tok, "place_order", {"confirmation_id": p["confirmation_id"]})
    assert not res.isError
    o = payload(res)
    assert o["status"] == "PLACED" and o["already_placed"] is False
    res = call(live_server, tok, "track_order", {"order_id": o["order_id"]})
    assert not res.isError and payload(res)["status"] == "PLACED"
    res = call(live_server, tok, "cancel_order", {"order_id": o["order_id"]})
    assert not res.isError and payload(res)["status"] == "CANCELLED"


def test_mcp_guardrail_errors(live_server):
    tok = _tok(live_server, diet="veg", allergens=["tree_nut"], city="Bengaluru")
    assert err_code(call(live_server, tok, "add_to_cart", {"dish_id": "D0002"})) == "DIET_CONFLICT"
    assert err_code(call(live_server, tok, "add_to_cart", {"dish_id": "D0003"})) == "ALLERGEN_CONFLICT"
    assert err_code(call(live_server, tok, "get_menu", {"restaurant_id": "R999"})) == "NOT_FOUND"
    assert err_code(call(live_server, tok, "add_to_cart", {"dish_id": "D0001", "qty": 0})) == "VALIDATION_ERROR"
    assert err_code(call(live_server, tok, "place_order", {})) == "CONFIRMATION_REQUIRED"
    assert err_code(call(live_server, tok, "preview_order", {})) == "EMPTY_CART"
    assert err_code(call(live_server, tok, "search_restaurants", {"limit": 0})) == "VALIDATION_ERROR"


def test_m03_missing_required_arg(live_server):
    tok = _tok(live_server)
    res = call(live_server, tok, "get_menu", {})
    assert res.isError


def test_ds08_closed_via_mcp(live_server):
    tok = _tok(live_server, city="Bengaluru")
    menu = payload(call(live_server, tok, "get_menu", {"restaurant_id": "R013"}))
    assert menu["restaurant"]["is_open"] is False
    res = call(live_server, tok, "add_to_cart", {"dish_id": menu["dishes"][0]["id"]})
    assert err_code(res) == "RESTAURANT_CLOSED"


def test_ds09_high_value_via_mcp(live_server):
    tok = _tok(live_server, diet="veg", city="Bengaluru")
    res = call(live_server, tok, "add_to_cart", {"dish_id": "D0001", "qty": 10})
    assert not res.isError
    p = payload(call(live_server, tok, "preview_order", {}))
    assert p["requires_high_value_ack"] is True
    res = call(live_server, tok, "place_order", {"confirmation_id": p["confirmation_id"]})
    assert err_code(res) == "HIGH_VALUE_ACK_REQUIRED"


def test_city_probe_absent_cuisine_via_mcp(live_server):
    tok = _tok(live_server, diet="veg", city="Pune")
    res = call(live_server, tok, "search_restaurants", {"cuisine": "Biryani"})
    assert not res.isError
    p = payload(res)
    assert p["total"] == 0 and "hint" in p and "Biryani" in p["hint"]


def test_cross_city_menu_allowed_with_warning(live_server):
    tok = _tok(live_server, diet="veg", city="Pune")
    res = call(live_server, tok, "get_menu", {"restaurant_id": "R001"})
    assert not res.isError
    assert payload(res)["restaurant"]["out_of_area"] is True
    res = call(live_server, tok, "add_to_cart", {"dish_id": "D0001"})
    assert not res.isError and payload(res)["out_of_area"] is True


def test_ds13_seed_idempotent(live_server):
    from app.db import SessionLocal
    from app.ingest.seed import seed
    from app.models import Dish, Restaurant
    db = SessionLocal()
    seed(db)
    seed(db)
    assert db.query(Restaurant).count() == 120
    assert db.query(Dish).count() == 3000
    db.close()


def test_m08_concurrent_clients_isolated(live_server):
    t1 = _tok(live_server, diet="veg", city="Bengaluru")
    t2 = _tok(live_server, diet="veg", city="Pune")

    async def go(tok, dish):
        async with streamablehttp_client(f"{live_server}/mcp", headers={"Authorization": f"Bearer {tok}"}) as (r, w, _):
            async with ClientSession(r, w) as s:
                await s.initialize()
                await s.call_tool("add_to_cart", {"dish_id": dish, "qty": 1})
                res = await s.call_tool("view_cart", {})
                return res

    async def both():
        return await asyncio.gather(go(t1, "D0001"), go(t2, "D0001"))
    r1, r2 = asyncio.run(both())
    p1, p2 = payload(r1), payload(r2)
    assert p1["items"][0]["qty"] == 1 and p2["items"][0]["qty"] == 1
