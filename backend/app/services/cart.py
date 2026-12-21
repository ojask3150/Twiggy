from sqlalchemy.orm import Session

from ..config import MAX_QTY
from ..errors import err
from ..models import Cart, CartItem, Dish, Restaurant, User, utcnow
from .rules import check_dish, validate_qty


def _get_or_create_cart(db: Session, user: User) -> Cart:
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    if not cart:
        cart = Cart(user_id=user.id, updated_at=utcnow())
        db.add(cart)
        db.flush()
    return cart


def _cart_items(db: Session, cart: Cart) -> list[CartItem]:
    return db.query(CartItem).filter(CartItem.cart_id == cart.id).order_by(CartItem.id).all()


def cart_hash(db: Session, cart: Cart, address: str) -> str:
    import hashlib
    import json
    rows = []
    for it in _cart_items(db, cart):
        d = db.get(Dish, it.dish_id)
        rows.append((it.dish_id, it.qty, d.price if d else 0))
    rows.sort()
    payload = json.dumps({"restaurant_id": cart.restaurant_id, "items": rows, "address": address}, sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()


def cart_view(db: Session, user: User) -> dict:
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    if not cart or not _cart_items(db, cart):
        return {
            "items": [], "total": 0, "restaurant": None, "violations": [],
            "empty": True, "over_budget": False, "budget": user.default_budget,
            "price_changed": False, "address": user.address,
        }
    r = db.get(Restaurant, cart.restaurant_id)
    violations = []
    items = []
    total = 0
    price_changed = False
    if r and not r.is_open:
        violations.append({"code": "RESTAURANT_CLOSED", "dish_id": None,
                           "reason": f"{r.name} is currently closed"})
    for it in _cart_items(db, cart):
        d = db.get(Dish, it.dish_id)
        if not d:
            violations.append({"code": "DISH_UNAVAILABLE", "dish_id": it.dish_id, "reason": "dish no longer exists"})
            continue
        conflict = check_dish(user.diet, user.allergens or [], d)
        if conflict:
            violations.append({"code": conflict[0], "dish_id": d.id, "reason": conflict[1]})
        if not d.available:
            violations.append({"code": "DISH_UNAVAILABLE", "dish_id": d.id, "reason": f"{d.name} is unavailable"})
        changed = d.price != it.unit_price_snapshot
        if changed:
            price_changed = True
        total += d.price * it.qty
        items.append({
            "dish_id": d.id, "name": d.name, "qty": it.qty, "price": d.price,
            "line_total": d.price * it.qty, "veg_type": d.veg_type,
            "jain_friendly": bool(d.jain_friendly), "spice_level": d.spice_level,
            "allergens": list(d.allergens or []), "prep_minutes": d.prep_minutes,
            "unit_price_snapshot": it.unit_price_snapshot, "price_changed": changed,
            "restaurant_id": d.restaurant_id,
        })
    budget = user.default_budget
    over_budget = budget is not None and total > budget
    return {
        "items": items, "total": total,
        "restaurant": {"id": r.id, "name": r.name, "city": r.city, "cuisine": r.cuisine,
                       "is_open": bool(r.is_open)} if r else None,
        "violations": violations, "empty": len(items) == 0, "over_budget": over_budget,
        "budget": budget, "price_changed": price_changed, "address": user.address,
    }


def add_to_cart(db: Session, user: User, dish_id: str, qty: int = 1) -> dict:
    validate_qty(qty)
    dish = db.get(Dish, dish_id)
    if not dish:
        raise err("NOT_FOUND", f"Dish {dish_id} not found")
    if not dish.available:
        raise err("DISH_UNAVAILABLE", f"{dish.name} is unavailable")
    r = db.get(Restaurant, dish.restaurant_id)
    if not r or not r.is_open:
        raise err("RESTAURANT_CLOSED", f"{r.name if r else dish.restaurant_id} is closed", "Choose an open restaurant")
    conflict = check_dish(user.diet, user.allergens or [], dish)
    if conflict:
        raise err(conflict[0], f"{dish.name}: {conflict[1]}", "Choose a dish marked not blocked in get_menu")
    cart = _get_or_create_cart(db, user)
    items = _cart_items(db, cart)
    if cart.restaurant_id and cart.restaurant_id != dish.restaurant_id and items:
        raise err("DIFFERENT_RESTAURANT",
                  f"Cart already has items from {cart.restaurant_id}; cannot add from {dish.restaurant_id}",
                  "Clear the cart first or finish this order")
    if not items:
        cart.restaurant_id = dish.restaurant_id
    existing = next((it for it in items if it.dish_id == dish_id), None)
    if existing:
        if existing.qty + qty > MAX_QTY:
            raise err("VALIDATION_ERROR", f"quantity would exceed max {MAX_QTY} per line")
        existing.qty += qty
    else:
        db.add(CartItem(cart_id=cart.id, dish_id=dish_id, qty=qty, unit_price_snapshot=dish.price))
    cart.updated_at = utcnow()
    db.commit()
    view = cart_view(db, user)
    view["out_of_area"] = r.city != user.city
    return view


def update_qty(db: Session, user: User, dish_id: str, qty: int) -> dict:
    if isinstance(qty, bool) or not isinstance(qty, int) or qty < 0 or qty > MAX_QTY:
        raise err("VALIDATION_ERROR", f"qty must be an integer between 0 and {MAX_QTY}")
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    if not cart:
        raise err("NOT_FOUND", f"{dish_id} is not in cart")
    item = db.query(CartItem).filter(CartItem.cart_id == cart.id, CartItem.dish_id == dish_id).first()
    if not item:
        raise err("NOT_FOUND", f"{dish_id} is not in cart")
    if qty == 0:
        db.delete(item)
        db.flush()
        if not _cart_items(db, cart):
            cart.restaurant_id = None
    else:
        item.qty = qty
    cart.updated_at = utcnow()
    db.commit()
    return cart_view(db, user)


def remove_item(db: Session, user: User, dish_id: str) -> dict:
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    item = db.query(CartItem).filter(CartItem.cart_id == cart.id, CartItem.dish_id == dish_id).first() if cart else None
    if item:
        db.delete(item)
        db.flush()
        if not _cart_items(db, cart):
            cart.restaurant_id = None
        db.commit()
        view = cart_view(db, user)
        view["message"] = f"Removed {dish_id}"
        return view
    view = cart_view(db, user)
    view["message"] = f"{dish_id} was not in cart; nothing to remove"
    return view


def clear_cart(db: Session, user: User) -> dict:
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    if cart:
        db.query(CartItem).filter(CartItem.cart_id == cart.id).delete()
        cart.restaurant_id = None
        cart.updated_at = utcnow()
        db.commit()
    return cart_view(db, user)
