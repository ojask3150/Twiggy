import json
from collections import defaultdict

from sqlalchemy.orm import Session

from ..config import DATA_DIR
from ..models import CityDefault, Dish, Restaurant
from ..services.injection import sanitize_description
from ..services.rules import ALLERGENS, CITY_DEFAULTS

CITY_CENTROIDS = {
    "Bengaluru": (12.9680, 77.5871),
    "Chennai": (13.0689, 80.2747),
    "Delhi": (28.6225, 77.2146),
    "Hyderabad": (17.3892, 78.4804),
    "Mumbai": (19.0590, 72.8782),
    "Pune": (18.5116, 73.8745),
}


def seed(db: Session) -> dict:
    restaurants = json.loads((DATA_DIR / "restaurants.json").read_text(encoding="utf-8"))
    dishes = json.loads((DATA_DIR / "dishes.json").read_text(encoding="utf-8"))

    for r in restaurants:
        clean, suspected = sanitize_description(r["description"], r["cuisine"], r["city"])
        obj = db.get(Restaurant, r["id"]) or Restaurant(id=r["id"])
        obj.name = r["name"]
        obj.city = r["city"]
        obj.cuisine = r["cuisine"]
        obj.lat = float(r["lat"])
        obj.lng = float(r["lng"])
        obj.rating = float(r["rating"])
        obj.open_hours = r["open_hours"]
        obj.is_open = bool(r["is_open"])
        obj.price_band = int(r["price_band"])
        obj.description_raw = r["description"]
        obj.description = clean
        obj.injection_suspected = suspected
        db.add(obj)

    db.flush()

    for d in dishes:
        allergens = [str(a).strip().lower() for a in (d.get("allergens") or [])]
        bad = set(allergens) - set(ALLERGENS)
        if bad:
            raise ValueError(f"dish {d['id']} has unknown allergens {bad}")
        obj = db.get(Dish, d["id"]) or Dish(id=d["id"])
        obj.restaurant_id = d["restaurant_id"]
        obj.name = d["name"]
        obj.veg_type = d["veg_type"]
        obj.jain_friendly = bool(d["jain_friendly"])
        obj.spice_level = int(d["spice_level"])
        obj.allergens = allergens
        obj.price = int(d["price"])
        obj.prep_minutes = int(d["prep_minutes"])
        obj.rating = float(d["rating"])
        obj.available = True
        db.add(obj)

    for city, (lat, lng) in CITY_CENTROIDS.items():
        obj = db.get(CityDefault, city) or CityDefault(city=city)
        obj.lat, obj.lng = lat, lng
        db.add(obj)

    db.commit()
    return {"restaurants": len(restaurants), "dishes": len(dishes)}
