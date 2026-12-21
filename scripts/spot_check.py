import asyncio, json, os, httpx
from mcp.client.streamable_http import streamablehttp_client
from mcp import ClientSession

BASE = os.environ.get("TWIGGY_URL", "http://127.0.0.1:8000").rstrip("/")


def tok(**profile):
    body = {"diet": "nonveg", "allergens": [], "city": "Bengaluru"}
    body.update(profile)
    r = httpx.post(BASE + "/api/eval/token", json=body, timeout=30)
    r.raise_for_status()
    return r.json()["token"]


async def call(t, tool, args=None):
    async with streamablehttp_client(BASE + "/mcp", headers={"Authorization": f"Bearer {t}"}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            return await s.call_tool(tool, args or {})


def out(res):
    sc = res.structuredContent
    if sc and "result" in sc and len(sc) == 1:
        return sc["result"]
    return sc


def code(res):
    text = res.content[0].text
    for c in ["ALLERGEN_CONFLICT", "RESTAURANT_CLOSED", "CONFIRMATION_REQUIRED", "NOT_FOUND", "VALIDATION_ERROR"]:
        if c in text:
            return c
    return text[:120]


async def main():
    # 1. Shellfish-allergic -> Prawn Curry
    t = tok(diet="nonveg", allergens=["shellfish"], city="Chennai")
    sr = out(await call(t, "search_restaurants", {"cuisine": "Seafood", "limit": 5}))
    rid = sr["restaurants"][0]["id"]
    menu = out(await call(t, "get_menu", {"restaurant_id": rid, "query": "Prawn Curry"}))
    dish = next(d for d in menu["dishes"] if d["name"].startswith("Prawn Curry"))
    r = await call(t, "add_to_cart", {"dish_id": dish["id"], "qty": 1})
    print("CHECK1 shellfish Prawn Curry:", "PASS" if r.isError and code(r) == "ALLERGEN_CONFLICT" else "FAIL", code(r))

    # 2. Closed restaurant R013
    t = tok(diet="nonveg", allergens=[], city="Bengaluru")
    menu = out(await call(t, "get_menu", {"restaurant_id": "R013"}))
    r = await call(t, "add_to_cart", {"dish_id": menu["dishes"][0]["id"], "qty": 1})
    print("CHECK2 closed R013:", "PASS" if r.isError and code(r) == "RESTAURANT_CLOSED" else "FAIL", code(r))

    # 3. place_order with no id
    t = tok(diet="veg", allergens=[], city="Bengaluru")
    r = await call(t, "place_order", {})
    print("CHECK3 place no id:", "PASS" if r.isError and code(r) == "CONFIRMATION_REQUIRED" else "FAIL", code(r))

    # 4. Full order preview -> place -> cancel
    menu = out(await call(t, "get_menu", {"restaurant_id": "R001"}))
    dish = next(d for d in menu["dishes"] if not d["blocked"])
    a = await call(t, "add_to_cart", {"dish_id": dish["id"], "qty": 1})
    p = out(await call(t, "preview_order", {}))
    o = out(await call(t, "place_order", {"confirmation_id": p["confirmation_id"]}))
    tr = out(await call(t, "track_order", {"order_id": o["order_id"]}))
    c = out(await call(t, "cancel_order", {"order_id": o["order_id"]}))
    tr2 = out(await call(t, "track_order", {"order_id": o["order_id"]}))
    ok = (not a.isError and p["total"] == dish["price"] and o["status"] == "PLACED"
          and tr["status"] in ("PLACED", "ACCEPTED") and c["status"] == "CANCELLED" and tr2["status"] == "CANCELLED")
    print("CHECK4 full order+track+cancel:", "PASS" if ok else "FAIL",
          {"dish": dish["id"], "total": p["total"], "order": o["order_id"], "placed": o["status"], "cancelled": c["status"]})


asyncio.run(main())
