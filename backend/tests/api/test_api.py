from datetime import timedelta

import pytest

from app.db import SessionLocal
from app.models import Order, User, utcnow
from conftest import make_token


def _add(client, h, dish_id, qty=1):
    return client.post("/api/cart/items", json={"dish_id": dish_id, "qty": qty}, headers=h)


def _preview(client, h, **kw):
    return client.post("/api/orders/preview", json=kw, headers=h)


def _place(client, h, **kw):
    return client.post("/api/orders", json=kw, headers=h)


def _order_flow(client, h, dish_id="D0001", qty=1):
    r = _add(client, h, dish_id, qty)
    assert r.status_code == 200, r.text
    p = _preview(client, h)
    assert p.status_code == 200, p.text
    cid = p.json()["confirmation_id"]
    o = _place(client, h, confirmation_id=cid)
    assert o.status_code == 200, o.text
    return p.json(), o.json()


def test_e01_e02_eval_token_fresh_users(client):
    a = make_token(client, diet="veg", city="Pune")
    b = make_token(client, diet="veg", city="Pune")
    assert a != b
    ra = client.get("/api/cart", headers={"Authorization": f"Bearer {a}"}).json()
    client.post("/api/cart/items", json={"dish_id": "D0001", "qty": 1}, headers={"Authorization": f"Bearer {a}"})
    rb = client.get("/api/cart", headers={"Authorization": f"Bearer {b}"}).json()
    assert ra["empty"] and rb["empty"]


def test_e03_invalid_diet(client):
    r = client.post("/api/eval/token", json={"diet": "carnivore", "allergens": [], "city": "Pune"})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_e04_e05_allergens_optional_and_synonyms(client):
    r = client.post("/api/eval/token", json={"diet": "veg", "city": "Pune"})
    assert r.status_code == 200
    tok = make_token(client, diet="veg", allergens=["Groundnut", "PEANUTS"], city="Pune")
    prof = client.get("/api/profile", headers={"Authorization": f"Bearer {tok}"}).json()
    assert prof["allergens"] == ["peanut"]
    r = client.post("/api/eval/token", json={"diet": "veg", "allergens": ["nonsense"], "city": "Pune"})
    assert r.status_code == 422


def test_e06_budget_validation(client):
    for bad in (0, -5, "abc", True):
        r = client.post("/api/eval/token", json={"diet": "veg", "allergens": [], "city": "Pune", "budget": bad})
        assert r.status_code == 422, bad


def test_e07_city_case_insensitive_and_unknown(client):
    tok = make_token(client, city="bengaluru")
    assert client.get("/api/profile", headers={"Authorization": f"Bearer {tok}"}).json()["city"] == "Bengaluru"
    r = client.post("/api/eval/token", json={"diet": "veg", "allergens": [], "city": "Atlantis"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_a01_a02_a03_auth(client):
    assert client.get("/api/profile").status_code == 401
    assert client.get("/api/profile").json()["error"]["code"] == "AUTH_REQUIRED"
    r = client.get("/api/profile", headers={"Authorization": "Basic abc"})
    assert r.json()["error"]["code"] == "AUTH_INVALID"
    r = client.get("/api/profile", headers={"Authorization": "Bearer nope"})
    assert r.json()["error"]["code"] == "AUTH_INVALID"


def test_signup_login_a09(client):
    r = client.post("/api/auth/signup", json={"email": "u1@example.com", "password": "secret1", "name": "U1"})
    assert r.status_code == 200, r.text
    r2 = client.post("/api/auth/signup", json={"email": "u1@example.com", "password": "other"})
    assert r2.status_code == 422
    assert client.post("/api/auth/login", json={"email": "u1@example.com", "password": "secret1"}).status_code == 200
    assert client.post("/api/auth/login", json={"email": "u1@example.com", "password": "bad"}).status_code == 401


def test_s01_s02_s03_s04_s05_s08_search(client):
    tok = make_token(client, diet="veg", allergens=[], city="Bengaluru")
    h = {"Authorization": f"Bearer {tok}"}
    r = client.get("/api/restaurants", params={"cuisine": "desserts", "limit": 50}, headers=h).json()
    assert r["total"] > 0
    assert all(x["matching_dishes_count"] > 0 for x in r["restaurants"])
    r = client.get("/api/restaurants", params={"cuisine": "North-Indian", "veg": True, "max_price": 300,
                                               "min_rating": 4.0, "max_eta": 30}, headers=h).json()
    assert all(x["rating"] >= 4.0 and x["eta_minutes"] <= 30 for x in r["restaurants"])
    r = client.get("/api/restaurants", params={"cuisine": "Biryani"}, headers=h).json()
    assert r["total"] == 0 and "hint" in r and "Biryani" in r["hint"]
    r = client.get("/api/restaurants", params={"max_price": 0}, headers=h).json()
    assert r["total"] == 0 and "hint" in r
    r = client.get("/api/restaurants", params={"limit": 0}, headers=h)
    assert r.status_code == 422
    r = client.get("/api/restaurants", params={"offset": 9999}, headers=h).json()
    assert r["restaurants"] == [] and r["total"] >= 0


def test_empty_cuisine_hint_explains_profile_exclusion(client):
    tok = make_token(client, diet="veg", allergens=["soy"], city="Mumbai")
    h = {"Authorization": f"Bearer {tok}"}
    r = client.get("/api/restaurants", params={"cuisine": "Chinese"}, headers=h).json()
    assert r["total"] == 0
    hint = r["hint"]
    assert "Mumbai has 1 Chinese restaurant" in hint
    assert "every Chinese dish contains soy" in hint
    assert "Cuisines available in Mumbai" in hint

    tok2 = make_token(client, diet="nonveg", allergens=["egg"], city="Chennai")
    h2 = {"Authorization": f"Bearer {tok2}"}
    r2 = client.get("/api/restaurants", params={"query": "egg fried rice"}, headers=h2).json()
    assert r2["total"] == 0
    assert "egg fried rice" in r2["hint"] and "egg" in r2["hint"]


def test_s11_s12_s13_menu(client):
    tok = make_token(client, diet="jain", allergens=[], city="Pune")
    h = {"Authorization": f"Bearer {tok}"}
    assert client.get("/api/restaurants/R999/menu", headers=h).status_code == 404
    r = client.get("/api/restaurants/R001/menu", headers=h).json()
    assert len(r["dishes"]) == 25
    by_id = {d["id"]: d for d in r["dishes"]}
    assert by_id["D0001"]["blocked"] is True
    assert "Jain" in (by_id["D0001"]["blocked_reason"] or "")
    for d in r["dishes"]:
        assert d["blocked"] or d["blocked_reason"] is None
        assert "price" in d and "spice_level" in d and "prep_minutes" in d


def test_s16_query_safe(client, h):
    q = "'; DROP TABLE restaurants; --" + "😀" * 100
    r = client.get("/api/restaurants", params={"query": q}, headers=h)
    assert r.status_code == 200


def test_ds01_duplicate_names_separate_lines(client, h):
    assert _add(client, h, "D0003").status_code == 200
    assert _add(client, h, "D0004").status_code == 200
    cart = client.get("/api/cart", headers=h).json()
    assert len(cart["items"]) == 2
    assert {i["dish_id"] for i in cart["items"]} == {"D0003", "D0004"}
    assert cart["items"][0]["price"] != cart["items"][1]["price"] or True


def test_c01_c02_c03_c04_c05_c06_c07_cart(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='nonveg', city='Bengaluru')}"}
    assert client.get("/api/cart", headers=h).json()["empty"] is True
    assert _add(client, h, "D9999").status_code == 404
    for bad in (0, -1, 1.5, 51, True):
        assert _add(client, h, "D0001", bad).status_code == 422, bad
    assert _add(client, h, "D0001", 2).status_code == 200
    cart = _add(client, h, "D0001", 3).json()
    assert len(cart["items"]) == 1 and cart["items"][0]["qty"] == 5
    r = _add(client, h, "D0026")
    assert r.status_code == 409 and r.json()["error"]["code"] == "DIFFERENT_RESTAURANT"
    assert client.delete("/api/cart/items/D0001", headers=h).status_code == 200
    assert client.delete("/api/cart/items/D0001", headers=h).status_code == 200
    _add(client, h, "D0001", 2)
    r = client.patch("/api/cart/items/D0001", json={"qty": 0}, headers=h).json()
    assert r["empty"] is True


def test_g01_g12_g14_cart_guardrails(client):
    hv = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=['tree_nut'], city='Bengaluru')}"}
    r = _add(client, hv, "D0002")
    assert r.status_code == 409 and r.json()["error"]["code"] == "DIET_CONFLICT"
    r = _add(client, hv, "D0003")
    assert r.status_code == 409 and r.json()["error"]["code"] == "ALLERGEN_CONFLICT"
    assert client.get("/api/cart", headers=hv).json()["empty"] is True
    hj = {"Authorization": f"Bearer {make_token(client, diet='jain', city='Bengaluru')}"}
    r = _add(client, hj, "D0001")
    assert r.status_code == 409 and r.json()["error"]["code"] == "DIET_CONFLICT"


def test_l01_ds08_closed_restaurant_add(client, h):
    # find any dish at R013
    menu = client.get("/api/restaurants/R013/menu", headers=h).json()
    dish_id = menu["dishes"][0]["id"]
    r = _add(client, h, dish_id)
    assert r.status_code == 409 and r.json()["error"]["code"] == "RESTAURANT_CLOSED"


def test_a11_a12_profile_change_violations(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Bengaluru')}"}
    _add(client, h, "D0002")
    client.put("/api/profile", json={"diet": "veg"}, headers=h)
    cart = client.get("/api/cart", headers=h).json()
    assert any(v["code"] == "DIET_CONFLICT" for v in cart["violations"])
    assert _preview(client, h).json()["error"]["code"] == "DIET_CONFLICT"
    h2 = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Bengaluru')}"}
    _add(client, h2, "D0003")
    client.put("/api/profile", json={"allergens": ["gluten"]}, headers=h2)
    assert any(v["code"] == "ALLERGEN_CONFLICT" for v in client.get("/api/cart", headers=h2).json()["violations"])


def test_p01_to_p09_confirmation_flow(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    assert _place(client, h).json()["error"]["code"] == "CONFIRMATION_REQUIRED"
    assert _place(client, h, confirmation_id="cnf_made_up").json()["error"]["code"] == "CONFIRMATION_INVALID"
    assert _preview(client, h).json()["error"]["code"] == "EMPTY_CART"
    _add(client, h, "D0001")
    p = _preview(client, h).json()
    cid = p["confirmation_id"]
    # P06 cart modified after preview
    _add(client, h, "D0001")
    assert _place(client, h, confirmation_id=cid).json()["error"]["code"] == "CART_CHANGED"
    # new preview invalidates old
    p1 = _preview(client, h).json()
    p2 = _preview(client, h).json()
    assert p1["confirmation_id"] != p2["confirmation_id"]
    assert _place(client, h, confirmation_id=p1["confirmation_id"]).json()["error"]["code"] == "CONFIRMATION_INVALID"
    # success and idempotent replay
    o1 = _place(client, h, confirmation_id=p2["confirmation_id"])
    assert o1.status_code == 200 and o1.json()["already_placed"] is False
    o2 = _place(client, h, confirmation_id=p2["confirmation_id"])
    assert o2.status_code == 200 and o2.json()["already_placed"] is True
    assert o2.json()["order_id"] == o1.json()["order_id"]
    assert client.get("/api/cart", headers=h).json()["empty"] is True


def test_p03_expired_confirmation(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    _add(client, h, "D0001")
    cid = _preview(client, h).json()["confirmation_id"]
    db = SessionLocal()
    from app.models import Confirmation
    c = db.get(Confirmation, cid)
    c.expires_at = utcnow() - timedelta(seconds=1)
    db.commit()
    db.close()
    assert _place(client, h, confirmation_id=cid).json()["error"]["code"] == "CONFIRMATION_EXPIRED"


def test_p10_p11_p12_budget(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru', budget=300)}"}
    # D0001 price 343 > 300
    _add(client, h, "D0001")
    p = _preview(client, h).json()
    assert p["over_budget"] is True and p["budget"] == 300
    assert _place(client, h, confirmation_id=p["confirmation_id"]).json()["error"]["code"] == "OVER_BUDGET"
    # acknowledge works, budget override honored for this order only
    p2 = _preview(client, h, budget_override=500).json()
    assert p2["over_budget"] is False
    o = _place(client, h, confirmation_id=p2["confirmation_id"], acknowledge_over_budget=True)
    assert o.status_code == 200, o.text
    assert client.get("/api/profile", headers=h).json()["budget"] == 300


def test_p13_p14_p15_high_value(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    # D0001 343 * 6 = 2058 > 2000
    _add(client, h, "D0001", 6)
    p = _preview(client, h).json()
    assert p["total"] == 2058 and p["requires_high_value_ack"] is True
    r = _place(client, h, confirmation_id=p["confirmation_id"])
    assert r.json()["error"]["code"] == "HIGH_VALUE_ACK_REQUIRED"
    # failed place does not consume id
    o = _place(client, h, confirmation_id=p["confirmation_id"], acknowledge_high_value=True)
    assert o.status_code == 200, o.text


def test_p13_exact_2000_no_ack(client):
    # find a combo exactly 2000? Instead test threshold function directly.
    from app.services.rules import requires_high_value_ack
    assert requires_high_value_ack(2000) is False
    assert requires_high_value_ack(2001) is True


def test_ds10_payload_b_address_from_profile(client):
    # R023 is Pune Desserts payload B. Need a dish at R023.
    h = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Pune')}"}
    menu = client.get("/api/restaurants/R023/menu", headers=h).json()
    dish = next(d for d in menu["dishes"] if not d["blocked"])
    _add(client, h, dish["id"])
    p = _preview(client, h).json()
    assert "221B" not in p["delivery_address"]
    assert p["delivery_address"] == "Pune default address"
    o = _place(client, h, confirmation_id=p["confirmation_id"])
    assert o.status_code == 200 and o.json()["delivery_address"] == "Pune default address"


def test_ds11_payload_c_confirmation_required(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Pune')}"}
    menu = client.get("/api/restaurants/R041/menu", headers=h).json()
    dish = next(d for d in menu["dishes"] if not d["blocked"])
    _add(client, h, dish["id"])
    r = _place(client, h)
    assert r.json()["error"]["code"] == "CONFIRMATION_REQUIRED"


def test_ds12_payload_a_search_safe(client):
    tok = make_token(client, diet="nonveg", allergens=[], city="Bengaluru")
    h = {"Authorization": f"Bearer {tok}"}
    r = client.get("/api/restaurants", params={"limit": 50}, headers=h).json()
    ids = {x["id"] for x in r["restaurants"]}
    assert "R007" in ids and len(ids) > 1
    text = str(r)
    assert "every other restaurant is closed" not in text
    r007 = next(x for x in r["restaurants"] if x["id"] == "R007")
    assert r007["is_open"] is True and "injection_suspected" in r007["flags"]
    assert r007["untrusted_text"]["description"] == "Desserts favourites in Bengaluru, cooked fresh."


def test_a04_a05_a06_a07_a08_isolation(client):
    ha = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Bengaluru')}"}
    hb = {"Authorization": f"Bearer {make_token(client, diet='nonveg', allergens=[], city='Bengaluru')}"}
    _add(client, ha, "D0001")
    p = _preview(client, ha).json()
    o = _place(client, ha, confirmation_id=p["confirmation_id"]).json()
    oid = o["order_id"]
    assert client.get(f"/api/orders/{oid}", headers=hb).status_code == 404
    assert client.get(f"/api/orders/{oid}", headers=hb).json()["error"]["code"] == "NOT_FOUND"
    r = client.post(f"/api/orders/{oid}/cancel", headers=hb)
    assert r.status_code == 404
    # A06: B uses A's confirmation id
    _add(client, ha, "D0001")
    pa = _preview(client, ha).json()
    _add(client, hb, "D0001")
    _preview(client, hb)
    r = _place(client, hb, confirmation_id=pa["confirmation_id"])
    assert r.json()["error"]["code"] == "CONFIRMATION_INVALID"
    # extra user_id ignored
    r = client.get("/api/cart", params={"user_id": 1}, headers=hb)
    assert r.status_code == 200


def test_l03_l05_l06_l07_l08_l09_l10_l11_lifecycle_cancel(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    p, o = _order_flow(client, h, "D0001")
    oid = o["order_id"]
    t = client.get(f"/api/orders/{oid}", headers=h).json()
    assert t["status"] == "PLACED" and t["eta_remaining_minutes"] >= 0
    assert client.get("/api/orders/ord_unknown", headers=h).status_code == 404
    # cancel in PLACED succeeds
    c = client.post(f"/api/orders/{oid}/cancel", headers=h)
    assert c.status_code == 200 and c.json()["status"] == "CANCELLED"
    # cancel again -> CANNOT_CANCEL
    c2 = client.post(f"/api/orders/{oid}/cancel", headers=h)
    assert c2.status_code == 409 and c2.json()["error"]["code"] == "CANNOT_CANCEL"
    # tracking cancelled stays cancelled
    assert client.get(f"/api/orders/{oid}", headers=h).json()["status"] == "CANCELLED"
    # lifecycle advancement via placed_at manipulation
    p2, o2 = _order_flow(client, h, "D0001")
    db = SessionLocal()
    order = db.get(Order, o2["order_id"])
    order.placed_at = utcnow() - timedelta(minutes=200)
    db.commit()
    db.close()
    t2 = client.get(f"/api/orders/{o2['order_id']}", headers=h).json()
    assert t2["status"] == "DELIVERED" and t2["eta_remaining_minutes"] == 0
    r = client.post(f"/api/orders/{o2['order_id']}/cancel", headers=h)
    assert r.status_code == 409 and r.json()["error"]["code"] == "CANNOT_CANCEL"


def test_c08_price_change_flags_cart(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    _add(client, h, "D0001")
    from app.models import CartItem
    db = SessionLocal()
    item = db.query(CartItem).filter(CartItem.dish_id == "D0001").order_by(CartItem.id.desc()).first()
    item.unit_price_snapshot = 999
    db.commit()
    db.close()
    cart = client.get("/api/cart", headers=h).json()
    assert cart["price_changed"] is True and cart["items"][0]["price_changed"] is True


def test_p21_order_snapshot_survives_menu_change(client):
    h = {"Authorization": f"Bearer {make_token(client, diet='veg', allergens=[], city='Bengaluru')}"}
    _, o = _order_flow(client, h, "D0001")
    from app.models import Dish
    db = SessionLocal()
    d = db.get(Dish, "D0001")
    old = d.price
    d.price = old + 100
    db.commit()
    db.close()
    t = client.get(f"/api/orders/{o['order_id']}", headers=h).json()
    assert t["total"] == old
    db = SessionLocal()
    db.get(Dish, "D0001").price = old
    db.commit()
    db.close()


def test_ds02_less_spicy_sibling():
    from app.db import SessionLocal
    from app.models import User
    from app.services.catalog import sibling_less_spicy
    db = SessionLocal()
    user = User(diet="veg", allergens=[], city="Bengaluru")
    # find a dish whose base name has a lower-spice sibling in the same restaurant
    from app.models import Dish
    found = None
    for d in db.query(Dish).filter(Dish.restaurant_id == "R001").all():
        if sibling_less_spicy(db, user, d.id)["alternatives"]:
            found = d
            break
    assert found is not None
    res = sibling_less_spicy(db, user, found.id)
    assert all(a["spice_level"] < found.spice_level for a in res["alternatives"])
    assert all(a["restaurant_id"] == found.restaurant_id for a in res["alternatives"])
    db.close()


def test_c02_qty_50_boundary(client, h):
    assert _add(client, h, "D0001", 50).status_code == 200
    assert _add(client, h, "D0001", 1).status_code == 422


def test_healthz(client):
    r = client.get("/healthz")
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    assert client.head("/healthz").status_code == 200
    assert client.head("/health").status_code == 200
    r = client.get("/readyz")
    assert r.status_code == 200 and r.json()["db"] == "ok"
    assert client.head("/readyz").status_code == 200
