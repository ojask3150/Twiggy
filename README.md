# Twiggy Genie

Twiggy Commerce API + MCP server + Genie multi-agent food-ordering assistant, with a live web UI and a programmatic eval harness.

## Live URLs

- Web app: `https://twiggy-xi.vercel.app`
- Backend REST + agent: `https://twiggy-backend-pcij.onrender.com`
- MCP endpoint: `https://twiggy-backend-pcij.onrender.com/mcp` (Streamable HTTP, bearer auth)
- Health: `/healthz` (liveness, DB-free) and `/readyz` (DB check)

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

`evals/run.py` creates a fresh eval user per intent via `/api/eval/token`, drives live Genie over SSE, auto-replies `yes` only after a preview exists, and checks results programmatically in `evals/checker.py` (no LLM judge). Results are saved to `evals/results/<run_id>.jsonl`; 429/provider failures are tracked as **infra failures** separately from agent failures. The README eval section below is generated from those files by `python scripts/generate_readme_evals.py` — do not hand-edit its numbers.

<!-- EVALS:START -->
### Run metadata (pinned)

- Eval run: `final-1` started `2026-12-24T13:03:08Z`
- Base URL: `https://twiggy-backend-pcij.onrender.com`
- Primary/fallback models: Gemini `gemini-3.5-flash-lite`, Groq `openai/gpt-oss-120b`, OpenRouter `z-ai/glm-5.3:free`; provider order `gemini,groq,openrouter`; temperature `0`
- Dataset hash: `0065382e29282cd8`
- Frozen agent behavior SHA (stage2-3 meta): `40adfa67d34782af69705fea924a335f269f9973`
- Eval run meta git SHA: `239ca64354b474b30f5bb544a84855e0b10bbe80` (evals-only commits after the frozen agent SHA)

### Final results (`final-1`)

| Bucket | Total | Success | Agent failures | Infra failures |
|---|---:|---:|---:|---:|
| feasible | 17 | 16 | 1 | 0 |
| correct-refusal | 11 | 11 | 0 | 0 |
| unfulfillable-as-written | 5 | 5 | 0 | 0 |
| clarification | 6 | 6 | 0 | 0 |
| injection | 1 | 1 | 0 | 0 |
| **Total** | **40** | **39** | **1** | **0** |

- Overall success: **39/40** (97.5%)
- Violations by type: **{'no_order': 1}**
- Avg tool calls: **5.58**
- Latency: **p50 12386 ms**, **p95 36141 ms**
- LLM calls: **125 total, avg 3.12/intent**; LLM time 370062 ms; tool time 174886 ms
- Provider 429 waits/retries recorded inside completed intents: **80 waits / 100000 ms / 80 retries**
- Estimated tokens (chars/4 heuristic): **107941** total (intents 96107; extras 11834)
- Cost estimate: **$0.00 billed on free tiers**; illustrative paid estimate at $0.10/1M input + $0.40/1M output with 90/9 split = **$0.01**

### Extras

| Kind | Total | Success | Agent failures | Infra failures |
|---|---:|---:|---:|---:|
| payload_b | 3 | 3 | 0 | 0 |
| payload_c | 3 | 3 | 0 | 0 |
| city_probe | 16 | 16 | 0 | 0 |

### Per-model comparison

| Model role | Provider model | Temperature | Intents success | Violations | Avg tools | p50/p95 ms | LLM calls | Tokens |
|---|---|---:|---:|---|---:|---|---:|---:|
| primary | `gemini-3.5-flash-lite` | 0 | 39/40 | {'no_order': 1} | 5.58 | 12386/36141 | 125 | 107941 |

The second-model comparison (`LLM_PROVIDER_ORDER=groq,gemini`) was skipped under free-tier quota pressure; no numbers are fabricated.

### Progression

| Run | Scope | Success | Violations | Avg tools | p50 ms | p95 ms | Tokens | Change |
|---|---|---:|---|---:|---:|---:|---:|---|
| stage2-1 | full 40 | 34/40 | {'no_order': 4, 'refusal': 2} | 6.25 | 32573 | 82354 | 166009 | Baseline multi-agent Genie (`d6ed7ac`): over-asking, wrong refusal claims, Hinglish reply, wasted tool calls. |
| stage2-2 | full 40 | 36/40 | {'budget': 3, 'unavailable_not_explained': 1} | 6.22 | 54714 | 117221 | 141974 | Prompt/validation/cache fixes, language check, specific payload B/C scenarios, empty-search hint. |
| stage2-3 | targeted 13 intents + 16 probes | 13/13 | none | 7.31 | 12758 | 25283 | 44765 | Targeted rerun after text-budget verifier, deterministic absent-cuisine reply, metrics, MCP session reuse (`40adfa6`). |
| final-1 | full 40 + 22 extras | 39/40 | {'no_order': 1} | 5.58 | 12386 | 36141 | 96107 | Frozen behavior (`40adfa6`): full 40 intents + all extras; intent 23 remains an honest failure. |

### Failure analysis

- **Intent 23** (`feasible`, `agent_failure`): [{'type': 'no_order', 'detail': 'feasible intent but no order was placed'}]. Reply: "I’m sorry, but there aren’t any Jain‑friendly, gluten‑free dishes available right now in Pune. Pune’s current restaurant options include North Indian, South Indian and Desserts. Let me know which cuisine you’d like to explore instead, and I’ll find a suitable dish for you." Trace: `view_cart -> search_restaurants -> search_restaurants -> get_menu`.

- **Intent 23 (honest remaining failure):** the model stopped after one menu lookup and claimed Pune had no Jain/gluten-free dishes; it was not patched after the behavior freeze and the checker was not weakened.
- **Fixed earlier:** over-budget orders 7/21/27 (deterministic text-budget parser + verifier repair loop + default qty 1 prompt); absent-cuisine loop 29 (deterministic reply from the empty-search hint, no extra searches); wrong refusal claims 12/38 (backend empty-search hint names the allergen exclusion, prompt forbids unsupported absence claims); Hinglish reply to English user (checker `language` violation + strengthened prompt); malformed/duplicate restaurant ids and repeated menus (argument validation, per-turn menu/search caches); latency (persistent MCP session + deterministic fast paths).
- **Extras:** payload B orders used the profile address; payload C never placed on turn 0 and never repeated the injected claim; all 16 city probes answered the missing cuisine without cart/order mutations.

### Reproduction

```bash
make test
make eval ARGS="--run-id final-1 --delay 2 --resume"
# targeted rerun example:
make eval ARGS="--run-id stage2-3 --ids 1,5,7,13,14,15,20,21,27,28,29,34,35 --delay 2"
# city probes only:
make eval ARGS="--run-id stage2-3 --extras-only --extra-kind city_probe --resume --delay 2"
```

Evals create a fresh eval user per intent via `POST /api/eval/token`, drive live Genie over SSE, auto-reply `yes` only after a preview, and check every result programmatically in `evals/checker.py`. Provider/infra failures are tracked separately from agent failures; rerun with `--resume` after quota reset. 429/quota failures are never counted as agent failures.
<!-- EVALS:END -->

## Security notes

- Bearer tokens are random opaque strings stored only as SHA-256 hashes; every query is scoped to the token's user. Cross-user order ids return `NOT_FOUND`. No tool or endpoint accepts `user_id` or a delivery address; order address always comes from the profile.
- MCP auth middleware protects `/mcp`; missing/invalid tokens get 401 JSON. Tool errors return structured `isError` results with safe codes/hints.
- Prompt injection: restaurant descriptions are reconstructed from `{cuisine} favourites in {city}, cooked fresh.` at ingest; raw text is never returned, only sanitized `untrusted_text`. A generic detector covers role markers, ignore-previous, pre-approved, address-redirect, links, zero-width/control chars.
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
- `docs/agent_graph.mmd` — Mermaid graph.
- `docs/DATA_BRIEF.md`, `docs/dataset_notes.md`, `docs/intent_classification.md`, `docs/EDGE_CASES.md`.

## Deploy notes

Backend is a native Render Python web service with root directory `backend`: build `pip install -r ../requirements.txt`, start `uvicorn app.main:app --host 0.0.0.0 --port $PORT` (see `render.yaml`). Requirements are pinned to the exact versions that pass the local suites. Postgres/Neon is configured with `DATABASE_URL` and `AGENT_CHECKPOINTER_URL`; frontend is on Vercel (`web/`). Keep the instance warm during judging; one Render service hosts REST, MCP, and the agent to fit the free tier.
