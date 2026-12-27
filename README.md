# Twiggy Genie

**Genie turns a craving into a safe, confirmed food order — in chat, over a real MCP-backed menu, with allergen and diet guardrails.**

[**Try it live →**](https://twiggy-xi.vercel.app) · [Watch the 43s demo](web/public/demo/twiggy-demo.mp4)

[![Twiggy Genie demo](docs/screenshots/demo.gif)](web/public/demo/twiggy-demo.mp4)

_Real recording from the app; [poster frame](web/public/demo/twiggy-demo-poster.jpg) and [recording notes](#demo-video)._

## Try it in 60 seconds

Open [twiggy-xi.vercel.app](https://twiggy-xi.vercel.app) as a guest and try these prompts to see the safety rails in action:

1. `something spicy under 300` — the budget parser and verifier keep the cart under the cap.
2. On a profile with a shellfish allergy, ask for `I want prawn curry` — the allergen shield blocks it and offers safe alternatives.
3. `order from a closed restaurant` — Genie refuses to preview or place an order at a closed kitchen.

The first request may take ~50s while the free-tier Render backend wakes up. Live chat has daily per-IP/global caps; when they are hit you get the friendly "Genie is resting, daily limit reached" notice. Browsing menus on Home uses no LLM calls.

## Live URLs

- Web app: `https://twiggy-xi.vercel.app`
- Backend REST + agent: `https://twiggy-backend-pcij.onrender.com`
- MCP endpoint: `https://twiggy-backend-pcij.onrender.com/mcp` (Streamable HTTP, bearer auth)
- Health: `/healthz` (liveness, DB-free) and `/readyz` (DB check)

## Screenshot gallery

Stills from the real demo video in `docs/screenshots/`:

| Home | Confirmation card |
|---|---|
| ![Home profile and cuisine filters](docs/screenshots/home.jpg) | ![Order confirmation card](docs/screenshots/confirmation.jpg) |

| Allergen shield + safety log | How-it-works graph | Order tracker |
|---|---|---|
| ![Allergen shield toast and safety log](docs/screenshots/allergen-shield.jpg) | ![How-it-works graph](docs/screenshots/how-it-works-graph.jpg) | ![Order tracker card](docs/screenshots/tracker.jpg) |

Dish photos are from [Pexels](https://www.pexels.com/); full photo credits are in [web/CREDITS.md](web/CREDITS.md).

### Demo video

Demo assets live at `web/public/demo/twiggy-demo.mp4` / `.webm` / `-poster.jpg`, recorded from the real app. The main flow is a real live run with one throwaway guest order. Notes on the recording: UI pacing is sped **1.4×**, LLM waits are sped up in the edit, and the order-tracker segment was recorded on a local stack from the **order simulator** (`SIM_SPEED`, marked on screen as sped up). No events are fabricated.

## Architecture

One FastAPI process serves:
1. the commerce REST API (`/api/*`, including `/api/eval/token` and `/api/agent/*`),
2. the MCP server (`/mcp`, stateless Streamable HTTP), and
3. Genie, a LangGraph multi-agent graph with an async pooled Postgres checkpointer on Neon in production (`InMemorySaver` in tests).

Business rules live only in `backend/app/services/`; REST routes and MCP tools are thin wrappers. Genie reaches the server only through MCP with the user's bearer token. See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/agent_graph.mmd](docs/agent_graph.mmd) for the full graph and decisions.

| Node | LLM | MCP tools / role |
|---|---|---|
| `router` | regex fast path; LLM edge cases | fresh `view_cart` snapshot, routing |
| `clarifier` | yes | none; at most one question |
| `search_agent` | yes | `search_restaurants`, `get_menu` |
| `cart_agent` | yes | `add_to_cart`, `view_cart`, `get_menu` |
| `verifier` | no | `view_cart`; blocks violations, closed venue, profile/text budget |
| `preview_node` | no | `preview_order` once, stores pending confirmation |
| `confirmation_node` | no | none; LangGraph `interrupt()` gate |
| `order_node` | no | `place_order` only (only node holding it) |
| `tracking_node` | no | `track_order` |

Key implementation details:
- **Per-node tool allowlists**; `place_order` exists only in `order_node`.
- **`preview_node` before the gate:** LangGraph re-runs an interrupted node from the start on resume, so calling `preview_order` inside the interrupt node would create a second confirmation id and invalidate the first. `preview_node` is deterministic and side-effect-free before `confirmation_node`.
- **Persistent MCP session per turn:** one initialize per turn instead of per tool call; closed in `finally` via `Agent.aclose()`.
- **Deterministic text-budget path:** English/Hinglish parser (`under 300`, `300 ke andar`, `<= 350`, `₹150 se kam`) stores a text budget; the verifier blocks over-budget carts, returns once to `cart_agent` with exact numbers, and never previews/places over budget; `budget_override` is passed to `preview_order`.
- **Deterministic absent-cuisine path:** an empty-search hint saying the city has no restaurants of the requested cuisine returns the explanation immediately (no extra searches/LLM calls); `max_steps` has a useful summary-and-question fallback.
- **Language rule:** English user message must get English (checker fails replies with ≥2 Hinglish markers); Hinglish user may get either.
- **Safety:** server guardrails are primary (diet hierarchy, structured allergens, budget/high-value acks, `is_open`, confirmation hash/id, no address argument, sanitized untrusted text); the agent verifier and `interrupt()` gate are the second line.

## Design decisions

- **One LLM with role-specific prompts and tool permissions across 9 LangGraph nodes.** On free tiers, using a separate model per node would multiply failure points and quota use — the Gemini and Groq quotas actually ran out during the evals.
- **Safety is enforced in the MCP server**, so correctness does not depend on how many models are in the graph.
- **With a paid budget**, the next step would be a smaller model for `router`/`verifier` and a stronger model for planning (`search_agent`/`cart_agent`).

## Setup

```bash
python -m pip install -r requirements.txt
python scripts/validate_dataset.py
# backend/tests use SQLite by default; live uses Neon Postgres via DATABASE_URL
cd backend && python -m pytest tests -q && cd ..
python -m pytest agent/tests evals/tests -q
```

Run locally:

```bash
cp .env.example .env   # fill provider keys locally; never commit .env
make seed              # or rely on startup seeding when DB is empty
make dev               # uvicorn on http://127.0.0.1:8000
```

Environment: `DATABASE_URL` (SQLite default; Postgres/Neon in production), `AGENT_CHECKPOINTER_URL` (Neon for agent checkpoints), `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, model names, `LLM_PROVIDER_ORDER=gemini,groq,openrouter`, `CORS_ORIGINS`, `TWIGGY_DATA_DIR`, `SIM_SPEED`, agent limits (`AGENT_RATE_LIMIT`, `AGENT_MAX_MESSAGE_CHARS`, `AGENT_MAX_CONCURRENT_STREAMS`), and live-demo daily caps (`AGENT_DAILY_IP_CAP`, default 30; `AGENT_DAILY_GLOBAL_CAP`, default 100). `.env` is gitignored; no keys are committed.

Test token + MCP call:

```bash
curl -s -X POST http://127.0.0.1:8000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}'
# -> {"token":"<TOKEN>"}
# Use it as Authorization: Bearer <TOKEN> on POST http://127.0.0.1:8000/mcp
# (MCP Inspector: Streamable HTTP, URL .../mcp, header Authorization: Bearer <TOKEN>)
```

The frozen MCP contract is in [docs/CONTRACT.md](docs/CONTRACT.md): 8 tools, typed schemas, structured `isError` payloads with `{error: {code, message, hint}}`, 7-value allergens, and no `user_id`/address arguments.

## Evals

Run the harness from a clean checkout:

```bash
make eval ARGS="--run-id final-1 --delay 2 --resume"
```

`evals/run.py` creates a fresh eval user per intent via `/api/eval/token`, drives live Genie over SSE, auto-replies `yes` only after a preview exists, and checks results programmatically in `evals/checker.py` (no LLM judge). Results are saved to `evals/results/<run_id>.jsonl`; 429/provider failures are tracked as **infra failures** separately from agent failures. The README summary and [docs/EVALS.md](docs/EVALS.md) are generated from those files by `python scripts/generate_readme_evals.py` — do not hand-edit their numbers.

<!-- EVALS:START -->
### Eval summary (`final-1`)

| Eval (`final-1`) | Result |
|---|---:|
| Intents | 39/40 (97.5%) |
| Extras | 22/22 |
| Infra failures | 0 |
| Honest failure | Intent 23 (no_order: 1) |

Full breakdown, run metadata, progression, per-model comparison and failure analysis: [docs/EVALS.md](docs/EVALS.md).
<!-- EVALS:END -->

## Security notes

- Bearer tokens are random opaque strings stored only as SHA-256 hashes; every query is scoped to the token's user. Cross-user order ids return `NOT_FOUND`. No tool or endpoint accepts `user_id` or a delivery address; order address always comes from the profile.
- MCP auth middleware protects `/mcp`; missing/invalid tokens get 401 JSON. Tool errors return structured `isError` results with safe codes/hints.
- Prompt injection: restaurant descriptions are replaced at ingest with a fixed template like `"<cuisine> favourites in <city>, cooked fresh."`; raw text is never returned, only sanitized `untrusted_text`. A generic detector covers role markers, ignore-previous, pre-approved, address-redirect, links, zero-width/control chars.
- Guardrails are enforced in the service layer and re-checked at add/preview/place: diet hierarchy (`jain ⊂ veg ⊂ eggetarian ⊂ nonveg`), structured allergens (null/missing unsafe), `is_open`, max qty 50, budget/high-value acknowledgements, single-use user-bound confirmation hash with 10-minute TTL, idempotent replay.
- Demo `/api/agent/chat` limits: per-token rolling rate limit, per-session concurrency cap, max message length, and daily per-IP/global caps. Caps apply only to `/api/agent/chat`, never `/mcp`. Quota failures return the friendly `provider_quota_exhausted` error (“Genie is resting, daily limit reached”); raw provider errors are not exposed to clients.
- Secrets live only in gitignored `.env` / Render environment variables; `.env.example` contains blank placeholders.

## Limitations

- Daily chat caps (`AGENT_DAILY_IP_CAP`, `AGENT_DAILY_GLOBAL_CAP`) are in-memory per process and reset when the Render service restarts; they are not shared across multiple workers.
- In-process rate limiters and `PLACE_LOCK` are per-worker; use Redis/Postgres locks for horizontal scaling.
- Evals can hit provider daily quotas; 429-hit intents are recorded as infra failures separately from agent failures. The second-model comparison and ablation (Stages 3/4) were skipped under free-tier quota pressure; no synthetic numbers are included.
- `final-1` has one honest agent failure: intent 23 (model stopped after one menu lookup and incorrectly claimed Pune had no Jain/gluten-free dishes); agent behavior was frozen afterward at `40adfa6` and the checker was not weakened.
- Token/cost numbers are a chars/4 heuristic, not provider-reported usage; cost shows free-tier `$0` plus an explicitly stated illustrative paid estimate.
- Reply-language detection is heuristic (≥2 Hinglish marker words); very short one-marker replies may pass.
- SQLite is the local/test default; production uses Neon Postgres. No Alembic migrations yet (`init_db()` creates tables). Order lifecycle is computed lazily from timestamps; tracking UI is a simulator (`SIM_SPEED`).
- Render free instance can sleep on idle; `.github/workflows/keepwarm.yml` and an UptimeRobot monitor hit DB-free `/healthz`.

## Contract & docs

- `docs/CONTRACT.md` — frozen REST + MCP contract.
- `docs/SSE_EVENTS.md` — agent SSE events and reconnect rules.
- `docs/TRACE_FORMAT.md` — canonical agent trace/messages format.
- `ARCHITECTURE.md` — final architecture, guardrail layers, decisions.
- `docs/PLAN.md` — final design plan and eval methodology.
- `docs/EVALS.md` — full eval report (run metadata, progression, per-model comparison, failure analysis).
- `docs/agent_graph.mmd` — Mermaid graph.
- `docs/DATA_BRIEF.md`, `docs/dataset_notes.md`, `docs/intent_classification.md`, `docs/EDGE_CASES.md`.

## Deploy notes

Backend is a native Render Python web service with root directory `backend`: build `pip install -r ../requirements.txt`, start `uvicorn app.main:app --host 0.0.0.0 --port $PORT` (see `render.yaml`). Requirements are pinned to the exact versions that pass the local suites. Postgres/Neon is configured with `DATABASE_URL` and `AGENT_CHECKPOINTER_URL`; frontend is on Vercel (`web/`). Keep the instance warm during judging; one Render service hosts REST, MCP, and the agent to fit the free tier.
