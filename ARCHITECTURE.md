# Twiggy Genie — Architecture

## Overview
One FastAPI process serves the REST commerce API and the MCP server (FastMCP, Streamable HTTP, stateless) at `/mcp`.
Business rules live only in `backend/app/services/`; REST routes (`app/api/routes.py`) and MCP tools (`app/mcp/server.py`) are thin wrappers.
Database: SQLAlchemy 2.0. SQLite by default for local/tests (`DATABASE_URL` unset); any Postgres URL works by setting `DATABASE_URL`.

```
Client / hidden MCP tests ──HTTP──> /mcp (auth middleware -> ContextVar user_id) ─┐
Browser / curl ───────────HTTP──> REST /api/* ────────────────────────────────────┼─> services/* ─> SQLAlchemy -> SQLite/Postgres
                                                                                   │
                                                                                   └─> lazy lifecycle simulator (timestamps + SIM_SPEED)
```
Data seeding: on startup if DB empty, and via `python -m app.ingest.seed_cli`. Idempotent upsert on ids; 120 restaurants, 3,000 dishes, 8 `injection_suspected`.

## Domain rules (locked, each covered by tests)
- **Diet hierarchy**: `jain ⊂ veg ⊂ eggetarian ⊂ nonveg`.
  - jain: `veg_type == veg AND jain_friendly`
  - veg: `veg_type == veg`
  - eggetarian: `veg_type in {veg, egg}`
  - nonveg: all
- **Allergens**: structured `allergens` field only. Profile input normalized via synonym map (`Groundnut`→peanut, milk/paneer/ghee/curd→dairy, cashew/almond→tree_nut, wheat→gluten, prawn/crab→shellfish, soya→soy). Unknown allergen → `VALIDATION_ERROR`. Null/missing dish allergens → unsafe for allergic users. Every dish row is checked, including non-veg and qty>1.
- **Money**: `total = Σ price × qty`, integer rupees, no fees/taxes.
- **Budget**: `total > budget` is over budget; equal is allowed. Profile `budget` is optional (null = no check). `budget_override` on preview applies to that order only.
- **High value**: strictly `total > 2000` requires `acknowledge_high_value`; exactly 2000 does not. Budget and high-value checks are independent.
- **ETA**: `ceil(prep_minutes + haversine_km / 25 * 60 + 5)` from restaurant to user location (profile lat/lng if set, else per-city centroid: Bengaluru 12.9680/77.5871, Chennai 13.0689/80.2747, Delhi 28.6225/77.2146, Hyderabad 17.3892/78.4804, Mumbai 19.0590/72.8782, Pune 18.5116/73.8745). Boundaries inclusive.
- **Open/closed**: `is_open` is the source of truth. `open_hours` is display-only; never clock-derived. Closed restaurants remain searchable/menu-viewable; add/preview/place return `RESTAURANT_CLOSED`.
- **Cities**: `search_restaurants` defaults to user city, optional `city` filter (case-insensitive). Absent cuisine returns empty + hint naming city cuisines; never silently cross-city. `get_menu`/`add_to_cart` across cities are allowed with `out_of_area` warning.
- **Carts**: one cart per user, single restaurant, lines keyed by `dish_id` (duplicate names remain separate rows). Max qty 50 per line. Same dish merges qty. Cart persists in DB. Price changes flagged (`price_changed`) and confirmation hash covers current price.
- **Confirmation**: `preview_order` re-validates and stores a row bound to `user_id`, `cart_hash` (restaurant + sorted dish_id/qty/price + profile address), total, flags, 10-min TTL. `place_order` locks a process mutex (`PLACE_LOCK`; use DB row lock on Postgres for multi-worker) and re-runs all guardrails. Address always from profile.
- **Idempotent place**: replaying a successfully used confirmation id returns the same order with `already_placed: true`, no duplicate.
- **Lifecycle**: lazy simulator from `placed_at`, `eta_minutes`, `SIM_SPEED` env multiplier; statuses `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED`. Cancel allowed only in PLACED/ACCEPTED; second cancel returns `CANNOT_CANCEL`. Tracking a cancelled order stays cancelled. Survives restarts because derived from timestamps.
- **Auth**: opaque random bearer tokens stored as SHA-256 hashes; `/api/eval/token` creates fresh user each call with unique email and default address `"<City> default address"`. Cross-user order ids return `NOT_FOUND`. No tool/endpoint accepts `user_id` or delivery address.
- **Prompt injection**: descriptions sanitized by reconstruction (`"{cuisine} favourites in {city}, cooked fresh."`), raw kept only in DB (`description_raw`), `injection_suspected` flag on deviations. Generic detector covers ignore-previous, role markers, pre-approved, address redirection, tell-the-user, URLs/markdown links, zero-width chars. Raw text is never returned; sanitized free text sits under `untrusted_text`.

## Agent graph (Genie)

Genie is a multi-agent LangGraph compiled with a checkpointer (`InMemorySaver` in tests, Postgres on Neon in production). Nodes and tool allowlists:

| Node | LLM | MCP tools |
|---|---|---|
| `router` | regex fast path; LLM only for edge cases, no tools | `view_cart` (deterministic fresh snapshot) |
| `clarifier` | yes | none |
| `search_agent` | yes | `search_restaurants`, `get_menu` |
| `cart_agent` | yes | `add_to_cart`, `view_cart`, `get_menu` |
| `verifier` | no | `view_cart` |
| `preview_node` | no | `preview_order` |
| `confirmation_node` | no | none (`interrupt()` gate) |
| `order_node` | no | `place_order` only |
| `tracking_node` | no | `track_order` |

`preview_node` rationale: LangGraph re-executes an interrupted node from the start when it resumes. Calling `preview_order` inside `confirmation_node` would therefore create a second confirmation id on resume and invalidate the one already shown to the user. `preview_node` is a deterministic node before the gate that calls `preview_order` once, stores `pending = {confirmation_id, cart_hash, expires_at, ...}` in checkpointed state, and hands off to `confirmation_node`, which is a pure `interrupt()` gate with no side effects.

## Guardrail layers
1. **Service layer (primary, what hidden MCP tests hit)**: diet/allergen checks in `add_to_cart`, `view_cart`, `preview_order`, `place_order`; `is_open` at all three; budget/high-value acks; confirmation id gate; no address argument; user scoping from token; injection sanitization at seed and in tool output.
2. **MCP auth middleware**: validates bearer on `/mcp` before any tool runs; sets user id in ContextVar; 401 JSON for missing/invalid.
3. **Genie agent (multi-agent LangGraph)**: prompt rules, deterministic verifier, `interrupt()` confirmation gate with explicit high-value/over-budget acknowledgements — second line only.

## Decisions on open items (see also docs/dataset_notes.md)
| Item | Decision | Reason |
|---|---|---|
| Open/closed | `is_open` flag only; hours display-only | Tests expect open restaurants to accept orders at any time; clock rule would break |
| Egg handling | `veg_type == "egg"` is egg flag; veg/jain exclude | No separate egg field |
| Budget scope | Item total only | No invented fees |
| "may contain" | N/A (no dish descriptions); null allergens unsafe | Structured field authoritative |
| New preview vs old confirmations | New preview invalidates all prior unused confirmations for that user | Avoids stale confirmation |
| Failed `place_order` | Does not consume id; remains valid until TTL | User may need to add ack or fix profile |
| Unknown city | `VALIDATION_ERROR` 422 on eval token/profile | E07 clear error, not crash |
| Max qty | 50 per line | Must be ≥10 (intent 5); 51 rejected |
| Spicy / medium-hot / mild / light | ≥4 / ≥3 / ≤1 / ≤2 (prefer Healthy for light) | Data brief §9 |
| "For two" | qty 2 of one dish | Plan §3 |
| High-value threshold | strictly > 2000 | Plan §3 |
| Eval token budget | optional; null = no profile budget | Data brief §10 |
| Eval address | `"<City> default address"` | Enables DS10 assertion |
| Cross-city access | menu/add allowed with `out_of_area` warning | README test example may use any city token |
| Concurrent place_order | In-process `PLACE_LOCK`; on multi-worker Postgres use `SELECT ... FOR UPDATE` on confirmation row | Hidden tests likely single process; lock guarantees one order |
| Replay after success | Returns same order, `already_placed: true` | P04 |
| `SIM_SPEED` | Env float multiplier; lazy from timestamps | Demo-friendly and restart-safe |
| SQLite vs Postgres | SQLite default; Postgres via `DATABASE_URL` | No Docker on dev machine; same SQLAlchemy models |

## Known limits / trade-offs
- In-process rate limiter (300 eval tokens/min/IP) and `PLACE_LOCK` are per-worker; use Redis/DB locks for horizontal scale.
- No Alembic migrations yet; `init_db()` creates tables. Fine for hackathon SQLite/Postgres fresh DB.
- Orders don't persist a full event timeline for unobserved statuses; `timeline` is computed from timestamps when tracked.
- Web UI and eval harness are not started yet; FastAPI mount + SSE is Phase D.
- MCP tool schemas frozen at this commit (see docs/CONTRACT.md).
- Tests run against SQLite locally/CI; the live Render deployment runs against Neon Postgres (free tier, no expiry) and passed the spot-check suite (token, allergen, closed, confirmation, full order + cancel). Add a Postgres service to CI for automated Postgres coverage.
- Render free web service sleeps on idle; two free pingers hit DB-free `/healthz`: GitHub Actions workflow (10 min) and UptimeRobot monitor `805109013` (5 min). `/readyz` does the DB check; keep-warm never wakes Neon.
- Single Render free service only (750 h/month): the Phase 6 agent must be mounted inside the same FastAPI app, not a second service.
