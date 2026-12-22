# Twiggy MCP + REST contract (frozen)

Base URL (local): `http://127.0.0.1:8000`
MCP endpoint: `POST/GET /mcp` (Streamable HTTP, stateless, `Authorization: Bearer <token>`)
REST error shape: `{"error": {"code": "...", "message": "...", "hint": "..."}}`
MCP error shape: `isError: true`, text content is `{"error": {"code": "...", "message": "...", "hint": "..."}}` (possibly prefixed by the SDK wrapper). Success returns `structuredContent` plus a JSON text summary.

No tool or endpoint accepts `user_id`. No tool accepts a delivery address. The user is always resolved from the bearer token.

## Error codes and hints

| Code | Meaning | Hint |
|---|---|---|
| `AUTH_REQUIRED` | Missing Authorization header | Send `Authorization: Bearer <token>` |
| `AUTH_INVALID` | Malformed/unknown/expired token, wrong scheme | Get a fresh token via `POST /api/eval/token` |
| `NOT_FOUND` | Unknown restaurant/dish/order, or another user's order | Check the id; cross-user ids are reported as not found |
| `VALIDATION_ERROR` | Bad argument/type/range/profile value | Fix the input as described in `message` |
| `ALLERGEN_CONFLICT` | Dish contains one of the user's allergens, or allergen data missing | Pick a dish with `blocked=false` from `get_menu` |
| `DIET_CONFLICT` | Dish violates user diet (`jain`/`veg`/`eggetarian`/`nonveg`) | Pick a dish with `blocked=false` from `get_menu` |
| `RESTAURANT_CLOSED` | Restaurant `is_open=false` at add/preview/place | Choose an open restaurant |
| `DISH_UNAVAILABLE` | Dish `available=false` | Choose another dish |
| `DIFFERENT_RESTAURANT` | Cart already holds items from another restaurant | Clear cart or finish current order |
| `EMPTY_CART` | Preview/place on empty cart | Add dishes with `add_to_cart` first |
| `CONFIRMATION_REQUIRED` | `place_order` called without `confirmation_id` | Call `preview_order` and confirm with the user |
| `CONFIRMATION_INVALID` | Unknown id, another user's id, or superseded by a newer preview | Preview again |
| `CONFIRMATION_EXPIRED` | Older than 10 minutes | Preview again |
| `CONFIRMATION_USED` | Already consumed (non-replay edge case) | Replaying a successfully placed id returns the same order with `already_placed: true` |
| `CART_CHANGED` | Cart hash differs from preview (items/qty/price/address changed) | Call `preview_order` again |
| `HIGH_VALUE_ACK_REQUIRED` | Total > ₹2000 and no `acknowledge_high_value` | Ask user to confirm, retry with `acknowledge_high_value=true` |
| `OVER_BUDGET` | Total > budget and no `acknowledge_over_budget` | Ask user, retry with `acknowledge_over_budget=true` or edit cart |
| `CANNOT_CANCEL` | Order in PREPARING/OUT_FOR_DELIVERY/DELIVERED/CANCELLED | No action |
| `RATE_LIMITED` | Too many eval token requests from one IP | Retry shortly |

## MCP tools

All tool inputs are JSON objects. Optional fields may be omitted. An unknown extra argument (including `user_id`) is ignored or rejected by schema validation and never used.

### 1. `search_restaurants` (read-only)
Input:
```json
{
  "cuisine": "South Indian",          // optional, case/alias tolerant ("north indian", "North-Indian")
  "veg": true,                        // optional, only veg dishes count as matches
  "max_price": 300,                   // optional int >= 0, inclusive
  "min_rating": 4.0,                  // optional float, inclusive
  "max_eta": 30,                      // optional int > 0, inclusive
  "query": "dosa",                    // optional text matched against dish/restaurant/cuisine
  "city": "Bengaluru",                // optional; defaults to user's city (case-insensitive)
  "lat": 12.97, "lng": 77.59,         // optional location override (both required together)
  "limit": 10,                        // 1..50, default 10
  "offset": 0,                        // >= 0, default 0
  "open_now": true                    // optional, filters by is_open only (never clock)
}
```
Output:
```json
{
  "restaurants": [{
    "id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru", "cuisine": "South Indian",
    "rating": 4.7, "open_hours": "10:00-23:00", "is_open": true, "price_band": 2,
    "lat": 13.04221, "lng": 77.61355, "flags": [], "eta_minutes": 36, "distance_km": 8.74,
    "matching_dishes_count": 12, "out_of_area": false,
    "untrusted_text": {"description": "South Indian favourites in Bengaluru, cooked fresh.", "name": "Chaat Hub 1"},
    "sample_matching_dishes": [{"id": "D0001", "name": "Mysore Masala Dosa", "price": 343,
      "spice_level": 4, "veg_type": "veg", "eta_minutes": 36, "allergens": []}]
  }],
  "total": 1, "limit": 10, "offset": 0,
  "hint": "only present when total == 0; names cuisines the city has or suggests relaxing filters"
}
```
Restaurants with zero safe matching dishes are excluded. ETA = `ceil(prep_minutes + haversine_km/25*60 + 5)`.

### 2. `get_menu` (read-only)
Input:
```json
{
  "restaurant_id": "R001",  // required
  "max_price": 300,         // optional inclusive
  "spice_max": 2,           // optional; null spice excluded
  "veg_only": true,         // optional
  "query": "dosa"           // optional name substring
}
```
Output:
```json
{
  "restaurant": {"id": "R001", "...": "same fields as search result plus eta_minutes, distance_km, out_of_area"},
  "dishes": [{
    "id": "D0001", "restaurant_id": "R001", "name": "Mysore Masala Dosa",
    "veg_type": "veg", "jain_friendly": false, "spice_level": 4, "allergens": [],
    "price": 343, "prep_minutes": 10, "rating": 4.1, "available": true,
    "blocked": false, "blocked_reason": null, "blocked_code": null, "eta_minutes": 36
  }],
  "count": 25
}
```
Closed restaurants are viewable (`restaurant.is_open=false`). `blocked=true` for diet/allergen conflicts or unavailable dishes; `blocked_reason` is a human explanation and `blocked_code` is `ALLERGEN_CONFLICT`, `DIET_CONFLICT` or `DISH_UNAVAILABLE`.

### 3. `add_to_cart` (write)
Input: `{"dish_id": "D0001", "qty": 1}` (`qty` integer 1..50, default 1)
Output: same shape as `view_cart` plus `out_of_area` boolean. Errors: `NOT_FOUND`, `VALIDATION_ERROR`, `DISH_UNAVAILABLE`, `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `DIFFERENT_RESTAURANT`. Same dish merges quantities.

### 4. `view_cart` (read-only)
Input: `{}`
Output:
```json
{
  "items": [{"dish_id": "D0001", "name": "Mysore Masala Dosa", "qty": 2, "price": 343,
    "line_total": 686, "veg_type": "veg", "jain_friendly": false, "spice_level": 4,
    "allergens": [], "prep_minutes": 10, "unit_price_snapshot": 343, "price_changed": false,
    "restaurant_id": "R001"}],
  "total": 686, "restaurant": {"id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru",
    "cuisine": "South Indian", "is_open": true},
  "violations": [{"code": "ALLERGEN_CONFLICT", "dish_id": "D0003", "reason": "contains gluten"}],
  "empty": false, "over_budget": false, "budget": null, "price_changed": false,
  "address": "Bengaluru default address"
}
```

### 5. `preview_order` (write)
Input: `{"budget_override": 500}` (optional positive int; applies to this preview only)
Output:
```json
{
  "confirmation_id": "cnf_...", "expires_at": "2026-12-21T12:10:00Z",
  "restaurant": {"id": "R001", "name": "Chaat Hub 1", "city": "Bengaluru", "cuisine": "South Indian", "is_open": true},
  "items": [{"dish_id": "D0001", "name": "Mysore Masala Dosa", "qty": 1, "price": 343,
    "line_total": 343, "prep_minutes": 10, "veg_type": "veg", "jain_friendly": false,
    "allergens": [], "spice_level": 4}],
  "total": 343, "eta_minutes": 36, "delivery_address": "Bengaluru default address",
  "requires_high_value_ack": false, "over_budget": false, "budget": null, "out_of_area": false
}
```
Errors: `EMPTY_CART`, `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `DISH_UNAVAILABLE`, `VALIDATION_ERROR`. A new preview invalidates all prior unused confirmations for the user.

### 6. `place_order` (destructive)
Input:
```json
{
  "confirmation_id": "cnf_...",       // optional in schema so missing gives CONFIRMATION_REQUIRED
  "acknowledge_high_value": false,    // required true only when total > 2000
  "acknowledge_over_budget": false    // required true only when total > budget
}
```
Output:
```json
{
  "order_id": "ord_...", "status": "PLACED", "restaurant_id": "R001",
  "items": [{"dish_id": "D0001", "name": "Mysore Masala Dosa", "qty": 1, "price": 343,
    "line_total": 343, "prep_minutes": 10, "veg_type": "veg", "jain_friendly": false,
    "allergens": [], "spice_level": 4}],
  "total": 343, "delivery_address": "Bengaluru default address", "eta_minutes": 36,
  "eta_remaining_minutes": 36, "placed_at": "2026-12-21T12:00:00Z",
  "timeline": [{"status": "PLACED", "at": "2026-12-21T12:00:00Z"}],
  "already_placed": false
}
```
Replaying the same confirmation id returns the same order with `already_placed: true`. Errors: `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CART_CHANGED`, `EMPTY_CART`, `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `DISH_UNAVAILABLE`, `HIGH_VALUE_ACK_REQUIRED`, `OVER_BUDGET`. Failed placement does not consume the id.

### 7. `track_order` (read-only)
Input: `{"order_id": "ord_..."}`
Output: same fields as `place_order` output (without `already_placed`), with current `status`, `timeline` of reached states, and `eta_remaining_minutes`. Statuses: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED`. Unknown or another user's id → `NOT_FOUND`.

### 8. `cancel_order` (destructive)
Input: `{"order_id": "ord_..."}`
Output: order object plus `"cancelled": true`, `status: "CANCELLED"`.
Errors: `NOT_FOUND`, `CANNOT_CANCEL` (not in PLACED/ACCEPTED, or already cancelled).

## REST endpoints

Auth: `Authorization: Bearer <token>` on all except signup/login/eval-token/healthz.

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/healthz`, `/health` | — | `{"status":"ok"}` liveness only — does **not** touch the DB, so keep-warm pingers let Neon sleep |
| GET | `/readyz` | — | `{"status":"ok","db":"ok"}` DB check or 503 |
| POST | `/api/eval/token` | `{"diet":"veg"\|"jain"\|"eggetarian"\|"nonveg","allergens":["peanut"],"city":"Bengaluru","budget":400?}` | `{"token":"..."}` — fresh user each call; `allergens`/`budget` optional; invalid values 422 `VALIDATION_ERROR` |
| POST | `/api/auth/signup` | `{"email","password","name"?}` | `{"token","user":{...}}` |
| POST | `/api/auth/login` | `{"email","password"}` | `{"token"}` |
| GET | `/api/profile` | — | `{"id","email","name","diet","allergens","city","budget","address","lat","lng"}` |
| PUT | `/api/profile` | any of `diet, allergens, city, budget, address, lat, lng, name` | updated profile |
| GET | `/api/restaurants` | query params same as `search_restaurants` (`cuisine, veg, max_price, min_rating, max_eta, query, city, lat, lng, limit, offset, open_now`) | same as tool output |
| GET | `/api/restaurants/{id}/menu` | `max_price, spice_max, veg_only, query` | same as tool output |
| GET | `/api/cart` | — | cart object |
| POST | `/api/cart/items` | `{"dish_id":"D0001","qty":1}` | cart object |
| PATCH | `/api/cart/items/{dish_id}` | `{"qty": 3}` (0 removes) | cart object |
| DELETE | `/api/cart/items/{dish_id}` | — | cart object (+`message`) |
| DELETE | `/api/cart` | — | empty cart object |
| POST | `/api/orders/preview` | `{"budget_override"?: 500}` | preview object |
| POST | `/api/orders` | `{"confirmation_id","acknowledge_high_value"?,"acknowledge_over_budget"?}` | order object |
| GET | `/api/orders/{id}` | — | order object (track) |
| POST | `/api/orders/{id}/cancel` | — | cancelled order object |
| GET | `/api/orders/{id}/events` | — | SSE stream of `order_update` events (polling every 1s until DELIVERED/CANCELLED) |

HTTP status map: 401 auth, 404 `NOT_FOUND`, 422 `VALIDATION_ERROR`, 409 domain conflicts, 429 `RATE_LIMITED`, 400 confirmation errors.
