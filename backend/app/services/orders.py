import secrets
import threading
from datetime import timedelta

from sqlalchemy.orm import Session

from ..config import CONFIRMATION_TTL_MINUTES, SIM_SPEED
from ..errors import err
from ..models import Cart, CartItem, Confirmation, Dish, Order, OrderEvent, Restaurant, User, utcnow
from .cart import _cart_items, cart_hash, cart_view
from .rules import check_dish, eta_minutes, haversine_km, requires_high_value_ack, user_location

PLACE_LOCK = threading.Lock()
STATUS_ORDER = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]


def _order_items_snapshot(db: Session, cart: Cart, user: User) -> list[dict]:
    r = db.get(Restaurant, cart.restaurant_id)
    ulat, ulng = user_location(user)
    km = haversine_km(ulat, ulng, r.lat, r.lng)
    out = []
    for it in _cart_items(db, cart):
        d = db.get(Dish, it.dish_id)
        out.append({
            "dish_id": d.id, "name": d.name, "qty": it.qty, "price": d.price,
            "line_total": d.price * it.qty, "prep_minutes": d.prep_minutes,
            "veg_type": d.veg_type, "jain_friendly": bool(d.jain_friendly),
            "allergens": list(d.allergens or []), "spice_level": d.spice_level,
        })
    return out


def preview_order(db: Session, user: User, budget_override=None) -> dict:
    if budget_override is not None and (isinstance(budget_override, bool) or not isinstance(budget_override, (int, float)) or budget_override <= 0):
        raise err("VALIDATION_ERROR", "budget_override must be a positive number")
    cart = db.query(Cart).filter(Cart.user_id == user.id).first()
    if not cart or not _cart_items(db, cart):
        raise err("EMPTY_CART", "Cart is empty", "Add dishes with add_to_cart first")
    view = cart_view(db, user)
    if not view["items"]:
        raise err("EMPTY_CART", "Cart is empty")
    for v in view["violations"]:
        raise err(v["code"], v["reason"], "Fix the cart before previewing")
    r = db.get(Restaurant, cart.restaurant_id)
    if not r or not r.is_open:
        raise err("RESTAURANT_CLOSED", f"{r.name if r else cart.restaurant_id} is closed")
    total = view["total"]
    address = user.address
    chash = cart_hash(db, cart, address)
    budget = int(budget_override) if budget_override is not None else user.default_budget
    over_budget = budget is not None and total > budget
    high_value = requires_high_value_ack(total)
    flags = {"requires_high_value_ack": high_value, "over_budget": over_budget,
             "budget_used": budget, "address": address}
    # P09: new preview invalidates prior unused confirmations for this user
    db.query(Confirmation).filter(Confirmation.user_id == user.id, Confirmation.used_at.is_(None),
                                  Confirmation.invalidated == False).update({"invalidated": True})  # noqa: E712
    cid = "cnf_" + secrets.token_urlsafe(18)
    expires = utcnow() + timedelta(minutes=CONFIRMATION_TTL_MINUTES)
    db.add(Confirmation(id=cid, user_id=user.id, cart_id=cart.id, cart_hash=chash, total=total,
                        flags=flags, expires_at=expires))
    db.commit()
    ulat, ulng = user_location(user)
    km = haversine_km(ulat, ulng, r.lat, r.lng)
    items = _order_items_snapshot(db, cart, user)
    eta = max(eta_minutes(it["prep_minutes"], km) for it in items)
    return {
        "confirmation_id": cid, "expires_at": expires.isoformat() + "Z",
        "restaurant": {"id": r.id, "name": r.name, "city": r.city, "cuisine": r.cuisine, "is_open": bool(r.is_open)},
        "items": items, "total": total, "eta_minutes": eta,
        "delivery_address": address, "requires_high_value_ack": high_value,
        "over_budget": over_budget, "budget": budget,
        "out_of_area": r.city != user.city,
    }


def _sim_status(order: Order, now=None) -> tuple[str, list[dict], int]:
    """Lazy lifecycle simulator. Returns (status, timeline, eta_remaining_minutes)."""
    now = now or utcnow()
    if order.status == "CANCELLED" or order.cancelled_at:
        return "CANCELLED", [{"status": "CANCELLED", "at": (order.cancelled_at or now).isoformat() + "Z"}], 0
    prep_max = max((i.get("prep_minutes", 10) for i in order.items_json), default=10)
    speed = max(SIM_SPEED, 0.0001)
    t1 = 1.0
    t2 = max(t1 + 0.5, 1.0 + prep_max)
    t3 = max(t2 + 0.5, order.eta_minutes - 5.0)
    t4 = max(t3 + 0.5, float(order.eta_minutes))
    elapsed = (now - order.placed_at).total_seconds() / 60.0 * speed
    marks = [("PLACED", 0.0), ("ACCEPTED", t1), ("PREPARING", t2),
             ("OUT_FOR_DELIVERY", t3), ("DELIVERED", t4)]
    status = "PLACED"
    timeline = []
    for name, t in marks:
        if elapsed >= t:
            status = name
            timeline.append({"status": name, "at": (order.placed_at + timedelta(minutes=t / speed)).isoformat() + "Z"})
        else:
            break
    remaining = max(0, int(round(t4 - elapsed))) if status != "DELIVERED" else 0
    return status, timeline, remaining


def _order_dict(order: Order) -> dict:
    status, timeline, remaining = _sim_status(order)
    return {
        "order_id": order.id, "status": status, "restaurant_id": order.restaurant_id,
        "items": order.items_json, "total": order.total, "delivery_address": order.address,
        "eta_minutes": order.eta_minutes, "eta_remaining_minutes": remaining,
        "placed_at": order.placed_at.isoformat() + "Z", "timeline": timeline,
    }


def place_order(db: Session, user: User, confirmation_id: str | None,
                acknowledge_high_value: bool = False, acknowledge_over_budget: bool = False) -> dict:
    if not confirmation_id:
        raise err("CONFIRMATION_REQUIRED", "confirmation_id is required",
                  "Call preview_order and ask the user to confirm before placing")
    with PLACE_LOCK:
        conf = db.get(Confirmation, confirmation_id)
        if not conf or conf.user_id != user.id:
            raise err("CONFIRMATION_INVALID", "Confirmation id is not valid for this user")
        if conf.used_at:
            if conf.order_id:
                order = db.get(Order, conf.order_id)
                if order and order.user_id == user.id:
                    out = _order_dict(order)
                    out["already_placed"] = True
                    return out
            raise err("CONFIRMATION_USED", "Confirmation id already used")
        if conf.invalidated:
            raise err("CONFIRMATION_INVALID", "Confirmation was superseded by a newer preview",
                      "Preview again and confirm the new total")
        if conf.expires_at < utcnow():
            raise err("CONFIRMATION_EXPIRED", "Confirmation id expired", "Preview again to get a fresh id")
        cart = db.query(Cart).filter(Cart.user_id == user.id).first()
        if not cart or not _cart_items(db, cart):
            raise err("CART_CHANGED", "Cart is empty or changed since preview", "Preview again")
        current_hash = cart_hash(db, cart, user.address)
        if current_hash != conf.cart_hash:
            raise err("CART_CHANGED", "Cart changed since preview", "Call preview_order again")
        view = cart_view(db, user)
        for v in view["violations"]:
            raise err(v["code"], v["reason"], "Remove or replace the conflicting item")
        r = db.get(Restaurant, cart.restaurant_id)
        if not r or not r.is_open:
            raise err("RESTAURANT_CLOSED", f"{r.name if r else cart.restaurant_id} is closed")
        total = view["total"]
        if requires_high_value_ack(total) and not acknowledge_high_value:
            raise err("HIGH_VALUE_ACK_REQUIRED", f"Order total Rs {total} exceeds Rs 2000",
                      "Confirm with the user and retry with acknowledge_high_value=true")
        budget = conf.flags.get("budget_used")
        if budget is not None and total > budget and not acknowledge_over_budget:
            raise err("OVER_BUDGET", f"Order total Rs {total} exceeds budget Rs {budget}",
                      "Retry with acknowledge_over_budget=true or adjust the cart")
        items = _order_items_snapshot(db, cart, user)
        ulat, ulng = user_location(user)
        km = haversine_km(ulat, ulng, r.lat, r.lng)
        eta = max(eta_minutes(it["prep_minutes"], km) for it in items)
        order = Order(id="ord_" + secrets.token_urlsafe(12), user_id=user.id,
                      restaurant_id=r.id, items_json=items, total=total,
                      address=user.address, status="PLACED", placed_at=utcnow(), eta_minutes=eta)
        db.add(order)
        db.add(OrderEvent(order_id=order.id, status="PLACED", at=order.placed_at))
        conf.used_at = utcnow()
        conf.order_id = order.id
        db.query(CartItem).filter(CartItem.cart_id == cart.id).delete()
        cart.restaurant_id = None
        cart.updated_at = utcnow()
        db.commit()
        out = _order_dict(order)
        out["already_placed"] = False
        return out


def _get_owned_order(db: Session, user: User, order_id: str) -> Order:
    order = db.get(Order, order_id)
    if not order or order.user_id != user.id:
        raise err("NOT_FOUND", f"Order {order_id} not found")
    return order


def track_order(db: Session, user: User, order_id: str) -> dict:
    order = _get_owned_order(db, user, order_id)
    return _order_dict(order)


def cancel_order(db: Session, user: User, order_id: str) -> dict:
    order = _get_owned_order(db, user, order_id)
    status, _, _ = _sim_status(order)
    if status == "CANCELLED":
        raise err("CANNOT_CANCEL", "Order is already cancelled")
    if status not in ("PLACED", "ACCEPTED"):
        raise err("CANNOT_CANCEL", f"Order is already {status} and cannot be cancelled")
    order.status = "CANCELLED"
    order.cancelled_at = utcnow()
    db.add(OrderEvent(order_id=order.id, status="CANCELLED", at=order.cancelled_at))
    db.commit()
    out = _order_dict(order)
    out["cancelled"] = True
    return out
