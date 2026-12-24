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
        city_restos = db.query(Restaurant).filter(Restaurant.city == target_city).all()
        city_cuisines = sorted({x.cuisine for x in city_restos})
        req_cuisine = normalize_cuisine(cuisine) if cuisine else None
        if req_cuisine and req_cuisine not in city_cuisines:
            resp["hint"] = f"{target_city} has no {req_cuisine} restaurants. Cuisines available in {target_city}: {', '.join(city_cuisines)}. Try one of these or change city."
        elif req_cuisine:
            same = [x for x in city_restos if x.cuisine == req_cuisine]
            why = _empty_reason(db, user, same, ulat, ulng, target_city, req_cuisine,
                                veg=veg, max_price=max_price, max_eta=max_eta, query=query,
                                open_now=open_now, min_rating=min_rating)
            resp["hint"] = (
                f"{target_city} has {len(same)} {req_cuisine} restaurant"
                f"{'s' if len(same) != 1 else ''}, but none has dishes matching your profile/filters: "
                f"{why}. Cuisines available in {target_city}: {', '.join(city_cuisines)}."
            )
        elif query:
            qn = query.strip().lower()
            matched = []
            for x in city_restos:
                x_km = haversine_km(ulat, ulng, x.lat, x.lng)
                for d in db.query(Dish).filter(Dish.restaurant_id == x.id, Dish.available == True).all():  # noqa: E712
                    if qn in d.name.lower():
                        matched.append((d, x, x_km))
            if matched:
                why = _dish_profile_reason(user, [d for d, _, _ in matched], f"'{query.strip()}'")
                if why:
                    resp["hint"] = (
                        f"{target_city} has {len(matched)} dish{'es' if len(matched) != 1 else ''} "
                        f"matching '{query.strip()}', but none is safe for your profile: {why}. "
                        f"Cuisines available in {target_city}: {', '.join(city_cuisines)}."
                    )
                else:
                    resp["hint"] = "No restaurants match all filters. Try relaxing price, rating, ETA or cuisine filters."
            else:
                resp["hint"] = "No restaurants match all filters. Try relaxing price, rating, ETA or cuisine filters."
        else:
            resp["hint"] = "No restaurants match all filters. Try relaxing price, rating, ETA or cuisine filters."
    return resp


def _dish_profile_reason(user, dish_list: list[Dish], subject: str) -> str | None:
    """Return a short profile-conflict reason when every dish is blocked by diet/allergens."""
    if not dish_list:
        return None
    conflicts = [check_dish(user.diet, user.allergens or [], d) for d in dish_list]
    if any(c is None for c in conflicts):
        return None
    codes = {c[0] for c in conflicts if c}
    if codes == {"ALLERGEN_CONFLICT"}:
        hits = set(user.allergens or [])
        common = set(hits)
        for d in dish_list:
            common &= set(d.allergens or [])
        use = common or set()
        if not use:
            for c in conflicts:
                if c and c[1].startswith("contains "):
                    use.add(c[1][len("contains "):])
        allergens = ", ".join(sorted(use)) or "an allergen"
        return f"every {subject} contains {allergens}"
    if codes == {"DIET_CONFLICT"}:
        return f"no {subject} matches your {user.diet} diet"
    return f"every {subject} conflicts with your diet or allergens"


def _empty_reason(db, user, restos: list[Restaurant], ulat: float, ulng: float, city: str,
                  label: str, *, veg=None, max_price=None, max_eta=None, query=None,
                  open_now=None, min_rating=None) -> str:
    active = list(restos)
    if open_now is not None:
        active = [r for r in active if bool(r.is_open) == bool(open_now)]
        if not active:
            return "none is open now" if open_now else "all are marked open (open_now=false)"
    if min_rating is not None:
        active = [r for r in active if r.rating >= min_rating]
        if not active:
            return f"none has rating >= {min_rating}"
    all_dishes: list[Dish] = []
    filter_reasons: set[str] = set()
    profile_safe_exists = False
    for r in active:
        dishes = db.query(Dish).filter(Dish.restaurant_id == r.id, Dish.available == True).all()  # noqa: E712
        all_dishes.extend(dishes)
        if not dishes:
            continue
        km = haversine_km(ulat, ulng, r.lat, r.lng)
        profile_safe = [d for d in dishes if check_dish(user.diet, user.allergens or [], d) is None]
        if profile_safe:
            profile_safe_exists = True
            filtered = profile_safe
            if veg:
                filtered = [d for d in filtered if d.veg_type == "veg"]
            if max_price is not None:
                filtered = [d for d in filtered if d.price <= max_price]
            if max_eta is not None:
                filtered = [d for d in filtered if eta_minutes(d.prep_minutes, km) <= max_eta]
            if query:
                qn = query.strip().lower()
                filtered = [d for d in filtered
                            if qn in d.name.lower() or qn in r.cuisine.lower() or qn in r.name.lower()]
            if not filtered:
                if veg:
                    filter_reasons.add("veg only")
                if max_price is not None:
                    filter_reasons.add(f"max_price {max_price}")
                if max_eta is not None:
                    filter_reasons.add(f"max_eta {max_eta}")
                if query:
                    filter_reasons.add(f"query '{query.strip()}'")
    if all_dishes and not profile_safe_exists:
        return _dish_profile_reason(user, all_dishes, f"{label} dish") or "no dish is safe for your profile"
    if filter_reasons:
        return "filters exclude all safe dishes (" + ", ".join(sorted(filter_reasons)) + ")"
    return "no dishes match your profile/filters"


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
