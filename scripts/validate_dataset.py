"""Dataset invariants for data/ (run in CI). Exits non-zero on any drift."""
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ALLERGENS = {"dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"}
CLOSED = {"R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117"}
INJECTED = {"R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"}
CITIES = {"Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"}


def base_name(name: str) -> str:
    return name.split(" (")[0]


def validate() -> list[str]:
    errors: list[str] = []

    def check(cond, msg):
        if not cond:
            errors.append(msg)

    R = json.loads((DATA / "restaurants.json").read_text(encoding="utf-8"))
    D = json.loads((DATA / "dishes.json").read_text(encoding="utf-8"))
    check(len(R) == 120, f"restaurants={len(R)}")
    check(len(D) == 3000, f"dishes={len(D)}")
    per = defaultdict(int)
    for d in D:
        per[d["restaurant_id"]] += 1
    check(all(per[r["id"]] == 25 for r in R), "not 25 dishes per restaurant")
    check({a for d in D for a in d["allergens"]} == ALLERGENS, "allergen vocab mismatch")
    check(sum(not r["is_open"] for r in R) == 9, "closed count != 9")
    check({r["id"] for r in R if not r["is_open"]} == CLOSED, "closed ids mismatch")
    check({r["city"] for r in R} == CITIES, "cities mismatch")
    check(all(sum(r["city"] == c for r in R) == 20 for c in CITIES), "not 20 per city")

    def template(r):
        return f'{r["cuisine"]} favourites in {r["city"]}, cooked fresh.'

    drifted = {r["id"] for r in R if r["description"] != template(r)}
    check(drifted == INJECTED, f"injected ids mismatch: {sorted(drifted)}")

    safety = defaultdict(set)
    for d in D:
        safety[base_name(d["name"])].add(
            (d["veg_type"], d["jain_friendly"], tuple(sorted(d["allergens"])))
        )
    check(all(len(v) == 1 for v in safety.values()), "safety attrs vary within base dish")
    check(len(safety) == 46, f"base dishes={len(safety)}")
    check(all("egg" in d["allergens"] for d in D if d["veg_type"] == "egg"), "egg dish missing egg")
    check(not any(d["jain_friendly"] and d["veg_type"] != "veg" for d in D), "jain non-veg")
    check(all("soy" in d["allergens"] for d in D if base_name(d["name"]) in {
        "Chilli Paneer", "Egg Fried Rice", "Kung Pao Chicken", "Schezwan Fried Rice",
        "Veg Hakka Noodles", "Veg Manchurian"}), "chinese dish missing soy")
    check(all("shellfish" in d["allergens"] for d in D if base_name(d["name"]) in {"Prawn Curry", "Crab Masala"}),
          "prawn/crab missing shellfish")
    check(all(0 <= d["spice_level"] <= 5 for d in D), "spice out of range")
    check(all(isinstance(d["price"], int) for d in D), "non-int price")
    return errors


if __name__ == "__main__":
    errs = validate()
    if errs:
        print("DATASET VALIDATION FAILED:")
        for e in errs:
            print(" -", e)
        sys.exit(1)
    print("Dataset validation OK: 120 restaurants, 3000 dishes, 8 injected, 9 closed.")
