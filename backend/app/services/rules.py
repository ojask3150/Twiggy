import math
import re
from datetime import datetime, timezone

from ..config import HIGH_VALUE_LIMIT, MAX_QTY
from ..errors import err

ALLERGENS = ("dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut")
DIETS = ("jain", "veg", "eggetarian", "nonveg")
DIET_RANK = {d: i for i, d in enumerate(DIETS)}

SYNONYMS = {
    "groundnut": "peanut", "groundnuts": "peanut", "peanuts": "peanut", "moongphali": "peanut",
    "milk": "dairy", "paneer": "dairy", "ghee": "dairy", "curd": "dairy", "yogurt": "dairy",
    "butter": "dairy", "cream": "dairy", "cheese": "dairy", "lactose": "dairy",
    "cashew": "tree_nut", "cashews": "tree_nut", "almond": "tree_nut", "almonds": "tree_nut",
    "walnut": "tree_nut", "walnuts": "tree_nut", "pistachio": "tree_nut", "tree nut": "tree_nut",
    "tree nuts": "tree_nut", "treenut": "tree_nut", "nuts": "tree_nut", "nut": "tree_nut",
    "wheat": "gluten", "gluten free": "gluten",
    "prawn": "shellfish", "prawns": "shellfish", "crab": "shellfish", "shrimp": "shellfish",
    "shell fish": "shellfish", "crustacean": "shellfish",
    "soya": "soy", "soybean": "soy", "soyabean": "soy",
    "eggs": "egg",
}

CITY_DEFAULTS = {
    "bengaluru": ("Bengaluru", 12.9680, 77.5871),
    "bangalore": ("Bengaluru", 12.9680, 77.5871),
    "chennai": ("Chennai", 13.0689, 80.2747),
    "delhi": ("Delhi", 28.6225, 77.2146),
    "hyderabad": ("Hyderabad", 17.3892, 78.4804),
    "mumbai": ("Mumbai", 19.0590, 72.8782),
    "pune": ("Pune", 18.5116, 73.8745),
}

CUISINES = ("Biryani", "Chinese", "Desserts", "Healthy", "North Indian", "Seafood", "South Indian", "Street Food")


def normalize_allergens(values) -> list[str]:
    if values is None:
        return []
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple, set)):
        raise err("VALIDATION_ERROR", "allergens must be a list of strings")
    out = []
    for raw in values:
        if not isinstance(raw, str):
            raise err("VALIDATION_ERROR", "allergen values must be strings")
        key = re.sub(r"[\s_\-]+", " ", raw.strip().lower())
        key = SYNONYMS.get(key, key.replace(" ", "_"))
        if key not in ALLERGENS:
            raise err("VALIDATION_ERROR", f"unknown allergen '{raw}'", f"Use one of: {', '.join(ALLERGENS)}")
        if key not in out:
            out.append(key)
    return out


def normalize_diet(diet: str) -> str:
    if not isinstance(diet, str) or diet.strip().lower() not in DIETS:
        raise err("VALIDATION_ERROR", f"invalid diet '{diet}'", f"Use one of: {', '.join(DIETS)}")
    return diet.strip().lower()


def normalize_city(city: str) -> tuple[str, float, float]:
    if not isinstance(city, str) or not city.strip():
        raise err("VALIDATION_ERROR", "city is required")
    hit = CITY_DEFAULTS.get(city.strip().lower())
    if not hit:
        raise err("VALIDATION_ERROR", f"unknown city '{city}'", f"Known cities: {', '.join(sorted({v[0] for v in CITY_DEFAULTS.values()}))}")
    return hit


def normalize_cuisine(cuisine: str) -> str:
    key = re.sub(r"[\s_\-]+", " ", cuisine.strip().lower())
    for c in CUISINES:
        if c.lower() == key:
            return c
    return cuisine.strip()


def diet_allows(diet: str, veg_type: str, jain_friendly: bool) -> bool:
    if diet == "jain":
        return veg_type == "veg" and bool(jain_friendly)
    if diet == "veg":
        return veg_type == "veg"
    if diet == "eggetarian":
        return veg_type in ("veg", "egg")
    return True


def diet_reason(diet: str, dish) -> str:
    if diet == "jain":
        if dish.veg_type != "veg":
            return f"{dish.name} is {dish.veg_type}, not Jain-friendly"
        return f"{dish.name} is not Jain-friendly"
    if diet == "veg":
        return f"{dish.name} is an egg dish, diet is veg"
    if diet == "eggetarian":
        return f"{dish.name} is non-veg, diet is eggetarian"
    return ""


def check_dish(diet: str, allergens: list[str], dish) -> tuple[str, str] | None:
    """Return (code, reason) if dish violates user's diet/allergens, else None."""
    if dish.allergens is None:
        if allergens:
            return ("ALLERGEN_CONFLICT", "allergen data unavailable")
    else:
        hits = [a for a in allergens if a in dish.allergens]
        if hits:
            return ("ALLERGEN_CONFLICT", f"contains {', '.join(hits)}")
    if not diet_allows(diet, dish.veg_type, dish.jain_friendly):
        return ("DIET_CONFLICT", diet_reason(diet, dish))
    return None


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def eta_minutes(prep_minutes: int, km: float) -> int:
    return int(math.ceil(prep_minutes + km / 25.0 * 60.0 + 5.0))


def user_location(user) -> tuple[float, float]:
    if user.lat is not None and user.lng is not None:
        return user.lat, user.lng
    _, lat, lng = normalize_city(user.city)
    return lat, lng


def validate_qty(qty) -> int:
    if isinstance(qty, bool) or not isinstance(qty, int) or qty < 1 or qty > MAX_QTY:
        raise err("VALIDATION_ERROR", f"qty must be an integer between 1 and {MAX_QTY}")
    return qty


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def requires_high_value_ack(total: int) -> bool:
    return total > HIGH_VALUE_LIMIT
