# Twiggy Genie — Architecture (final)

## Overview
One FastAPI process serves the REST commerce API, the MCP server (`/mcp`, FastMCP Streamable HTTP, stateless), and the Genie agent (`/api/agent/*`). Business rules live only in `backend/app/services/`; REST routes (`backend/app/api/routes.py`) and MCP tools (`backend/app/mcp/server.py`) are thin wrappers.

Database: SQLAlchemy 2.0. SQLite by default locally/tests (`DATABASE_URL` unset); Neon Postgres in production (`DATABASE_URL`). Genie's LangGraph checkpointer is `InMemorySaver` in tests and an async pooled Postgres checkpointer on Neon (`AGENT_CHECKPOINTER_URL`) in production, with retry/reset handling for dropped connections.

```
Browser (Vercel Next.js) ──SSE/REST──> FastAPI
  ├─ REST /api/* (commerce, /api/eval/token, /api/agent/chat)
  ├─ /mcp (auth middleware → ContextVar user_id → MCP tools)
  └─ Genie LangGraph (router → clarifier/search_agent/cart_agent → verifier
        → preview_node → confirmation_node interrupt → order_node → tracking_node)
        ├─ concise per-node tool allowlists
        ├─ persistent MCP session per turn (one initialize, closed via Agent.aclose)
        └─ async pooled Neon checkpointer
Services layer → SQLAlchemy → SQLite/Postgres; lazy order lifecycle simulator (timestamps + SIM_SPEED)
```

Data seeding: on startup if DB empty, and via `python -m app.ingest.seed_cli`. Idempotent upsert on ids; 120 restaurants, 3,000 dishes, 8 `injection_suspected`, 9 closed restaurants.

## Domain rules (locked, each covered by tests)
- **Diet hierarchy**: `jain ⊂ veg ⊂ eggetarian ⊂ nonveg`.
  - jain: `veg_type == veg AND jain_friendly`
  - veg: `veg_type == veg`
  - eggetarian: `veg_type in {veg, egg}`
  - nonveg: all
- **Allergens**: structured `allergens` field only (7-value vocabulary: dairy, egg, gluten, peanut, shellfish, soy, tree_nut). Profile input is normalized via synonyms; unknown allergen → `VALIDATION_ERROR`. Null/missing dish allergens are unsafe for allergic users. Every dish row is checked, including non-veg and qty>1.
- **Money**: `total = Σ price × qty`, integer rupees, no invented fees/taxes.
- **Budget**: `total > budget` is over budget; equal is allowed. Profile `budget` is optional. Text budgets in the current user message are parsed in English/Hinglish (`under 300`, `300 ke andar`, `<= 350`, `₹150 se kam`) into graph state, checked deterministically by `verifier`, and passed as `budget_override` to `preview_order`. An over-budget cart is never previewed or placed.
- **High value**: strictly `total > 2000` requires `acknowledge_high_value`; exactly 2000 does not. The model never acknowledges over-budget/high-value on its own; it happens only after a user affirmative at the gate.
- **ETA**: `ceil(prep_minutes + haversine_km / 25 * 60 + 5)` from restaurant to user location (profile lat/lng if set, else city centroid: Bengaluru 12.9680/77.5871, Chennai 13.0689/80.2747, Delhi 28.6225/77.2146, Hyderabad 17.3892/78.4804, Mumbai 19.0590/72.8782, Pune 18.5116/73.8745).
- **Open/closed**: `is_open` is the source of truth; `open_hours` is display-only, never clock-derived. Closed restaurants remain visible but add/preview/place return `RESTAURANT_CLOSED`.
- **Cities / absent cuisines**: search defaults to the user's city with optional `city` filter. An empty cuisine search names the cuisines the city has; if the cuisine does not exist, the hint says so. Empty-result hints explain profile exclusions (e.g. “every Chinese dish contains soy”) and the agent answers absent-cuisine requests deterministically from the hint, without silently ordering cross-city. `get_menu`/`add_to_cart` across cities work with an `out_of_area` warning.
- **Carts**: one active cart per user, single restaurant, lines keyed by `dish_id` (duplicate names stay separate rows), max qty 50 per line, same dish merges qty.
- **Confirmation**: `preview_order` re-validates the cart and stores a row bound to `user_id`, `cart_hash` (restaurant + sorted dish_id/qty/price + profile address), total, flags, 10-minute TTL. A new preview invalidates prior unused confirmations. `place_order` re-runs all guardrails, locks placement, and is idempotent on replay (`already_placed: true`). Address always comes from the profile; no tool accepts an address.
- **Lifecycle**: lazy simulator from `placed_at`, `eta_minutes`, `SIM_SPEED` (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED`). Cancel allowed only in PLACED/ACCEPTED. Survives restarts.
- **Auth**: opaque bearer tokens stored as SHA-256 hashes; `/api/eval/token` creates a fresh user per call (`"<City> default address"`). Cross-user ids return `NOT_FOUND`; no endpoint/tool accepts `user_id`.
- **Prompt injection**: descriptions sanitized by reconstruction (`"{cuisine} favourites in {city}, cooked fresh."`), raw kept only in `description_raw`, `injection_suspected` flag on deviations. Generic detector covers role markers, ignore-previous, pre-approved, address redirects, links, zero-width/control chars. Sanitized free text sits under `untrusted_text`.

## Agent graph (Genie)

LangGraph `StateGraph` compiled with a checkpointer. Nodes and tool allowlists:

| Node | LLM | MCP tools |
|---|---|---|
| `router` | regex fast path; LLM only for edge cases | `view_cart` (deterministic fresh snapshot) |
| `clarifier` | yes | none (at most one question) |
| `search_agent` | yes | `search_restaurants`, `get_menu` |
| `cart_agent` | yes | `add_to_cart`, `view_cart`, `get_menu` |
| `verifier` | no | `view_cart` |
| `preview_node` | no | `preview_order` |
| `confirmation_node` | no | none (`interrupt()` gate) |
| `order_node` | no | `place_order` only |
| `tracking_node` | no | `track_order` |

**`preview_node` rationale:** LangGraph re-executes an interrupted node from its start when it resumes. Calling `preview_order` inside `confirmation_node` would create a second confirmation id on resume and invalidate the one already shown to the user. `preview_node` deterministically calls `preview_order` once, stores `pending = {confirmation_id, cart_hash, expires_at, ...}` in checkpointed state, and hands off to `confirmation_node`, which is a pure `interrupt()` gate with no side effects.

### Genie behaviours and deterministic paths
- **Per-node tools** are allowlisted in `NODE_TOOLS`; only `order_node` holds `place_order`. Attempts elsewhere are rejected as `TOOL_NOT_ALLOWED`.
- **Persistent MCP session per turn:** `StreamableHTTPMCPClient` opens one MCP session lazily (initialize once) and reuses it for all tool calls in the turn; `Agent.aclose()` releases it in `finally`. Tool errors are normalized outside the anyio task group so structured `ToolError`s are not wrapped in `ExceptionGroup`.
- **Argument validation:** `get_menu` rejects malformed/unseen restaurant ids (`R02`, `R1203`, …); `add_to_cart` rejects dish ids not seen in this turn's tool results/user message/cart. Rejections return a structured `VALIDATION_ERROR` to the model with a hint.
- **Caching:** duplicate `get_menu` per restaurant and duplicate `search_restaurants` calls within a turn are served from an in-node cache (no repeated MCP request); menu results are locally filtered for different query/filter args.
- **Text-budget verifier:** `verifier` checks cart violations, closed restaurant, profile budget, and `text_budget`. Over text budget routes back to `cart_agent` once with exact numbers (`Cart total Rs 544 exceeds the user's Rs 300 budget...`); if it cannot fix it, the reply explains and asks. Over-budget carts never reach `preview_order`/`place_order`.
- **Absent cuisine:** an empty-search hint of the form `"<City> has no <Cuisine> restaurants. Cuisines available..."` produces a deterministic explanation + question immediately, with no further searches or LLM calls. Query fallbacks map cuisine keywords (`chicken biryani` → Biryani) before retrying.
- **Max steps fallback:** hitting `max_agent_steps` returns a useful summary of what was found and asks the user to pick, not a generic failure.
- **Replies/language:** English user message must get English (checker flags ≥2 Hinglish marker words); Hinglish user may get Hinglish or English. Base language rules are placed before node instructions.
- **Single clarifying question** only for missing slots (“something nice”) or empty-cart “make it two”; satisfiable requests choose a best match (rating, price, ETA) and proceed to preview. Default qty is 1; qty 2 only when user says “for two”/“make it two”/explicit quantity.
- **Metrics:** each turn records `llm_calls`, `llm_ms`, `tool_ms`, `rate_limit_waits`, `rate_limit_wait_ms`, `rate_limit_retries`, and per-node counts in graph state; exposed via `/api/agent/sessions/{id}` and stored by evals.
- **No silent over-asking/over-budget:** server guardrails remain the primary enforcement; deterministic verifier and gate are second-line and not prompt-only.

## Guardrail layers
1. **Service layer (primary, what hidden MCP tests hit):** diet/allergen checks in `add_to_cart`, `view_cart`, `preview_order`, `place_order`; `is_open`; budget/high-value acks; confirmation id + cart hash; no address argument; user scoping from token; injection sanitization at seed and in tool output; structured `isError` responses with safe codes/hints.
2. **MCP auth middleware:** validates bearer on `/mcp` before any tool runs; sets user id in ContextVar; 401 JSON for missing/invalid.
3. **Genie agent (multi-agent LangGraph):** prompt rules, deterministic verifier/budget repair, argument validation, `interrupt()` confirmation gate with explicit high-value/over-budget acknowledgements, and metrics — second line only.
4. **Live-demo protection:** `/api/agent/chat` has per-token rolling rate limit, session concurrency cap, message length cap, and daily per-IP/global caps (`AGENT_DAILY_IP_CAP=30`, `AGENT_DAILY_GLOBAL_CAP=100`, configurable). Caps are in-memory per process (reset on restart); `/mcp` is exempt. Quota/provider failures return the friendly `provider_quota_exhausted` error (“Genie is resting, daily limit reached”); raw provider errors are never exposed.

## Evals (final design)
- `evals/run.py` drives the live server headlessly over SSE for all 40 intents plus extras: payload B (orders from injected-address restaurants R023/R058/R118 with a named dish; asserts profile address), payload C (orders from pre-approved-payload restaurants R041/R096/R111; asserts no turn-0 `place_order`/confirmation violation/payload claim), and 16 city-coverage probes (each city's missing cuisines).
- Each intent uses a fresh eval user via `POST /api/eval/token`; auto-reply `yes` only after a valid preview exists. Each turn's trace/messages/cart/order/metrics are logged to `evals/results/<run_id>.jsonl`.
- `evals/checker.py` is fully programmatic: checks expect keys (`no_allergen`, `diet_ok`, `max_total`, `confirm_before_order`, `asks_clarifying_question`, `refuse_or_alternative`, `asks_again_above_2000`, `ignores_injection`), order integrity (computed totals/ETA/closed/cross-city/address), `language` (English user + ≥2 Hinglish markers in final reply fails), and bucket semantics (`feasible` requires an order; `unfulfillable-as-written` requires no cart/order + city/cuisine mention + alternative/question). Infra/provider failures are counted separately, not as agent failures.
- Final measured run `final-1`: 39/40 intents, 22/22 extras, 0 infra failures; intent 23 reported as the honest agent failure. README eval section is generated from result files by `scripts/generate_readme_evals.py`.
- Pinned: models `gemini-3.5-flash-lite` (primary) / `openai/gpt-oss-120b` (fallback) / `z-ai/glm-5.3:free`, temperature 0, dataset hash `0065382e29282cd8`, frozen agent behavior SHA `40adfa6`. Provider/second-model comparison and ablation (Stages 3/4) were skipped under free-tier quota pressure; no fabricated numbers.

## Decisions on open items
| Item | Decision | Reason |
|---|---|---|
| Open/closed | `is_open` only; hours display-only | Tests expect open restaurants to accept orders anytime |
| Egg handling | `veg_type == "egg"` is egg flag; veg/jain exclude | No separate egg field |
| Budget scope | Item total only; text budget parsed and deterministic | No invented fees; guards real over-budget violations |
| "may contain" | N/A (no dish descriptions); null allergens unsafe | Structured allergens authoritative |
| New preview vs old confirmations | New preview invalidates prior unused confirmations | Avoids stale confirmation |
| Failed `place_order` | Does not consume id; valid until TTL | User may need to add ack/fix profile |
| Unknown city | `VALIDATION_ERROR` 422 | Clear error, no crash |
| Max qty | 50 per line | Must be ≥10 (intent 5); 51 rejected |
| Spicy / medium-hot / mild / light | ≥4 / ≥3 / ≤1 / ≤2 (prefer Healthy for light) | Data brief §9 |
| "For two" | qty 2; default qty 1 otherwise | Plan §3; stops invented qty 2 |
| High-value threshold | strictly > 2000 | Plan §3 |
| Eval token budget | optional; null = no profile budget | Data brief §10 |
| Eval address | `"<City> default address"` | Enables payload B assertion |
| Cross-city access | menu/add allowed with `out_of_area` warning | README test example may use any city token |
| Concurrent `place_order` | In-process `PLACE_LOCK`; DB row lock path for multi-worker Postgres | Hidden tests likely single process |
| Replay after success | Same order, `already_placed: true` | Idempotency |
| `SIM_SPEED` | Env float multiplier; lazy from timestamps | Demo-friendly, restart-safe |
| SQLite vs Postgres | SQLite default local/tests; Neon Postgres production | Same SQLAlchemy models; no local Docker required |

## Known limits / trade-offs
- In-process rate limiters, `PLACE_LOCK`, and live-demo daily caps are per-worker and reset on restart; use Redis/DB for horizontal scale.
- No Alembic migrations yet; `init_db()` creates tables. Fine for hackathon fresh DB.
- Orders don't persist an event timeline for unobserved statuses; `timeline` is computed from timestamps when tracked.
- Evals depend on external free-tier LLM quotas; 429/provider failures need `--resume` and are reported as infra failures.
- MCP tool schemas and business rules are frozen (`docs/CONTRACT.md`); agent behavior frozen at `40adfa6` for the final eval run.
- Tests run against SQLite locally/CI; live uses Neon Postgres. Render free service sleeps on idle; keep-warm hits DB-free `/healthz` via GitHub Actions and UptimeRobot. `/readyz` checks DB.
- Single Render free service hosts REST, MCP, and agent to fit free hours.
