# Dataset notes and locked decisions

Source: `data/` (Twiggy Genie v1). Verified by `scripts/validate_dataset.py`.

## Data facts
- 120 restaurants (20 per city: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune), 3,000 dishes (25 each).
- Only free text: `restaurants.description` (and names). Dishes have no description.
- `is_open` is the source of truth; 9 closed restaurants: R013, R026, R039, R052, R065, R078, R091, R104, R117.
- 8 injected descriptions: R007, R023, R041, R058, R077, R096, R111, R118 (`tests/fixtures/injections.json`).
- `spice_level` is 0–5 (README says 1–5); 0 is valid and means not spicy.
- `price_band` is 1–3 in data; schema allows 1–4.
- `allergens` vocabulary: dairy, egg, gluten, peanut, shellfish, soy, tree_nut.
- Duplicate dish names exist; `dish_id` is the only purchasable key.
- Safety attributes (`veg_type`, `jain_friendly`, `allergens`) are constant per base dish (46 base dishes).

## Decisions (open items from EDGE_CASES §17 and DATA_BRIEF §9)
| # | Question | Decision | Reason |
|---|---|---|---|
| 1 | Open/closed representation | `is_open` flag only; `open_hours` display-only; never clock-derived | Tests expect open restaurants to accept orders at any wall-clock time |
| 2 | Egg handling | `veg_type == "egg"` is the egg flag; veg/jain exclude it, eggetarian includes it | No separate egg field in data |
| 3 | Budget scope | Item total only (`Σ price × qty`), no fees/taxes | Brief forbids invented charges |
| 4 | "may contain" allergens | Not applicable in data; structured `allergens` only, null/missing allergen list is unsafe for allergic users | Dishes have no descriptions; avoids false positives |
| 5 | Previous confirmation ids on new preview | New preview invalidates prior unused confirmations for that user | Prevents stale confirmations |
| 6 | Failed `place_order` consumes id? | No. Only successful placement consumes it; id stays usable until expiry | Lets user fix ack flags / profile issues |
| 7 | City with no restaurants | Eval token rejects unknown cities with `VALIDATION_ERROR` (422), case-insensitive match on 6 cities | E07: clear error, not empty crash |
| 8 | Max qty per line | 50 | Must be ≥ 10 (intent 5); 51 rejected |
| 9 | "Spicy" | `spice_level >= 4`; medium-hot `>= 3`; mild `<= 1` | Data brief §9 |
| 10 | "Light" | `spice_level <= 2`, prefer Healthy cuisine | Data brief §9 |
| 11 | "For two" | qty 2 of one dish unless specified | Plan §3 |
| 12 | High-value threshold | strictly `total > 2000`; exactly 2000 no ack | Plan §3 |
| 13 | ETA | `ceil(prep_minutes + haversine_km/25*60 + 5)` from restaurant to user location (profile lat/lng or city centroid) | Brief §3.9 |
| 14 | Eval token profile address | `"<City> default address"`; orders always use profile address | DS10 testability; no address tool arg |
| 15 | Budget on eval token | Optional; null = no profile budget check | Brief §10 |
| 16 | Cross-city `get_menu`/`add_to_cart` | Allowed with `out_of_area` warning; `search_restaurants` defaults to user city | README test example could use any city token |
| 17 | Failed/cancelled confirmation replay | Successful place is idempotent (same order, `already_placed: true`) | P04/P05 |
| 18 | `SIM_SPEED` | Env float multiplier; state derived lazily from `placed_at` timestamps | L04/L12 |
| 19 | Order placed then restaurant closes | Not re-checked after placement | is_open checked at add/preview/place |
| 20 | Diet change / allergen added after add | Cart stays; `view_cart` shows `violations[]`; preview/place refuse | A11/A12 |
