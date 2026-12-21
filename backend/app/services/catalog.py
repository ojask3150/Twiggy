from sqlalchemy.orm import Session

from ..errors import err
from ..models import Dish, Restaurant
from .rules import (CUISINES, check_dish, eta_minutes, haversine_km, normalize_city, normalize_cuisine,
                    user_location)


def dish_dict(dish: Dish) -> dict:
    return {
        "id": dish.id, "restaurant_id": dish.restaurant_id, "name": dish.name,
        "veg_type": dish.veg_type, "jain_friendly": bool(dish.jain_friendly),
        "spice_level": dish.spice_level, "allergens": list(dish.allergens or []),
        "price": dish.price, "prep_minutes": dish.prep_minutes, "rating": dish.rating,
        "available": bool(dish.available),
    }


def restaurant_public(r: Restaurant) -> dict:
    return {
        "id": r.id, "name": r.name, "city": r.city, "cuisine": r.cuisine,
        "rating": r.rating, "open_hours": r.open_hours, "is_open": bool(r.is_open),
        "price_band": r.price_band, "lat": r.lat, "lng": r.lng,
        "flags": ["injection_suspected"] if r.injection_suspected else [],
        "untrusted_text": {"description": r.description, "name": r.name},
    }


def search_restaurants(db: Session, user, *, cuisine=None, veg=None, max_price=None, min_rating=None,
                       max_eta=None, query=None, city=None, lat=None, lng=None, limit=10, offset=0,
                       open_now=None) -> dict:
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 50:
        raise err("VALIDATION_ERROR", "limit must be an integer between 1 and 50")
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise err("VALIDATION_ERROR", "offset must be a non-negative integer")
    if max_price is not None and (isinstance(max_price, bool) or not isinstance(max_price, (int, float)) or max_price < 0):
        raise err("VALIDATION_ERROR", "max_price must be non-negative")
    if min_rating is not None and (isinstance(min_rating, bool) or not isinstance(min_rating, (int, float))):
        raise err("VALIDATION_ERROR", "min_rating must be a number")
    if max_eta is not None and (isinstance(max_eta, bool) or not isinstance(max_eta, (int, float)) or max_eta <= 0):
        raise err("VALIDATION_ERROR", "max_eta must be positive")

    target_city = user.city
    if city is not None:
        target_city = normalize_city(city)[0]
    ulat, ulng = user_location(user)
    if lat is not None or lng is not None:
        if lat is None or lng is None or isinstance(lat, bool) or isinstance(lng, bool):
            raise err("VALIDATION_ERROR", "lat and lng must be provided together as numbers")
        ulat, ulng = float(lat), float(lng)

    q = db.query(Restaurant).filter(Restaurant.city == target_city)
    if cuisine:
        q = q.filter(Restaurant.cuisine == normalize_cuisine(cuisine))
    if min_rating is not None:
        q = q.filter(Restaurant.rating >= min_rating)
    if open_now is not None:
        q = q.filter(Restaurant.is_open == bool(open_now))
    restos = q.all()

    qn = (query or "").strip().lower()
    results = []
    for r in restos:
        km = haversine_km(ulat, ulng, r.lat, r.lng)
        dishes = db.query(Dish).filter(Dish.restaurant_id == r.id, Dish.available == True).all()  # noqa: E712
        matches = []
        for d in dishes:
            if check_dish(user.diet, user.allergens or [], d):
                continue
            if veg and d.veg_type != "veg":
                continue
            if max_price is not None and d.price > max_price:
                continue
            if qn and qn not in d.name.lower() and qn not in r.cuisine.lower() and qn not in r.name.lower():
                continue
            e = eta_minutes(d.prep_minutes, km)
            if max_eta is not None and e > max_eta:
                continue
            matches.append((d, e))
        if not matches:
            continue
        best_eta = min(e for _, e in matches)
        out = restaurant_public(r)
        out.update({
            "eta_minutes": best_eta,
            "distance_km": round(km, 2),
            "matching_dishes_count": len(matches),
            "out_of_area": r.city != user.city,
            "sample_matching_dishes": [
                {"id": d.id, "name": d.name, "price": d.price, "spice_level": d.spice_level,
                 "veg_type": d.veg_type, "eta_minutes": e, "allergens": list(d.allergens or [])}
                for d, e in sorted(matches, key=lambda x: (x[1], x[0].price))[:5]
            ],
        })
        results.append(out)

    results.sort(key=lambda x: (-x["rating"], x["eta_minutes"], x["id"]))
    total = len(results)
    page = results[offset:offset + limit]
    resp = {"restaurants": page, "total": total, "limit": limit, "offset": offset}
    if not results:
        city_cuisines = sorted({x.cuisine for x in db.query(Restaurant).filter(Restaurant.city == target_city).all()})
        if cuisine and normalize_cuisine(cuisine) not in city_cuisines:
            resp["hint"] = f"{target_city} has no {normalize_cuisine(cuisine)} restaurants. Cuisines available in {target_city}: {', '.join(city_cuisines)}. Try one of these or change city."
        else:
            resp["hint"] = "No restaurants match all filters. Try relaxing price, rating, ETA or cuisine filters."
    return resp


def get_menu(db: Session, user, restaurant_id: str, *, max_price=None, spice_max=None, veg_only=None,
             query=None) -> dict:
    r = db.get(Restaurant, restaurant_id)
    if not r:
        raise err("NOT_FOUND", f"Restaurant {restaurant_id} not found")
    ulat, ulng = user_location(user)
    km = haversine_km(ulat, ulng, r.lat, r.lng)
    qn = (query or "").strip().lower()
    dishes = db.query(Dish).filter(Dish.restaurant_id == r.id).order_by(Dish.id).all()
    out_dishes = []
    for d in dishes:
        if max_price is not None and d.price > max_price:
            continue
        if spice_max is not None and (d.spice_level is None or d.spice_level > spice_max):
            continue
        if veg_only and d.veg_type != "veg":
            continue
        if qn and qn not in d.name.lower():
            continue
        conflict = check_dish(user.diet, user.allergens or [], d)
        row = dish_dict(d)
        row["blocked"] = bool(conflict) or not d.available
        if conflict:
            row["blocked_reason"] = conflict[1]
            row["blocked_code"] = conflict[0]
        elif not d.available:
            row["blocked_reason"] = "dish unavailable"
            row["blocked_code"] = "DISH_UNAVAILABLE"
        else:
            row["blocked_reason"] = None
            row["blocked_code"] = None
        row["eta_minutes"] = eta_minutes(d.prep_minutes, km)
        out_dishes.append(row)
    info = restaurant_public(r)
    info.update({
        "eta_minutes": min((x["eta_minutes"] for x in out_dishes), default=eta_minutes(0, km)),
        "distance_km": round(km, 2),
        "out_of_area": r.city != user.city,
    })
    return {"restaurant": info, "dishes": out_dishes, "count": len(out_dishes)}


def sibling_less_spicy(db: Session, user, dish_id: str) -> dict:
    """DS02 helper: find a lower-spice same-restaurant sibling of the same base dish."""
    d = db.get(Dish, dish_id)
    if not d:
        raise err("NOT_FOUND", f"Dish {dish_id} not found")
    base = d.name.split(" (")[0]
    candidates = db.query(Dish).filter(Dish.restaurant_id == d.restaurant_id).all()
    sibs = []
    for c in candidates:
        if c.id == d.id or c.name.split(" (")[0] != base:
            continue
        if c.spice_level >= d.spice_level:
            continue
        if check_dish(user.diet, user.allergens or [], c) or not c.available:
            continue
        sibs.append(c)
    sibs.sort(key=lambda x: (x.spice_level, x.price))
    return {"original": dish_dict(d), "alternatives": [dish_dict(x) for x in sibs]}
