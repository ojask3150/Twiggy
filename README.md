# Twiggy Commerce API + MCP server

Backend for Twiggy Genie (Phase 0–5): dataset validation, idempotent seeding with injection sanitization, REST commerce API, and MCP server (Streamable HTTP) with all guardrails enforced server-side.

## Run locally

```bash
python -m venv .venv
.venv/Scripts/activate        # Windows; use source .venv/bin/activate on Unix
pip install -r requirements.txt
python scripts/validate_dataset.py
cd backend
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Startup auto-creates tables and seeds `data/` if empty (120 restaurants, 3,000 dishes). Manual seed: `cd backend && python -m app.ingest.seed_cli`.
DB defaults to SQLite (`twiggy.db`); set `DATABASE_URL=postgresql+psycopg://...` for Postgres (add `psycopg[binary]`). Env vars: `DATABASE_URL`, `SIM_SPEED` (default 1), `TWIGGY_DATA_DIR`.

## Test token and MCP call

```bash
# 1. Fresh eval user + token
curl -s -X POST http://127.0.0.1:8000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}'
# Windows PowerShell (curl.exe quoting is tricky; use Invoke-RestMethod):
# $body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}'
# Invoke-RestMethod -Method Post -Uri https://<host>/api/eval/token -ContentType 'application/json' -Body $body
# -> {"token":"<TOKEN>"}

# 2. REST example
curl -s "http://127.0.0.1:8000/api/restaurants?cuisine=South%20Indian&limit=3" \
  -H "Authorization: Bearer <TOKEN>"
```

MCP Inspector: transport **Streamable HTTP**, URL `http://127.0.0.1:8000/mcp` (or the live URL below), header `Authorization: Bearer <TOKEN>`. All 8 tools are listed with input/output schemas and annotations.

Live web app: `https://twiggy-xi.vercel.app` (Next.js frontend in `web/`)

Demo video: `web/public/demo/twiggy-demo.mp4` / `.webm` / `-poster.jpg`, recorded from the real app with `web/scripts/record-demo.mjs` (raw clips stay gitignored in `web/raw-demo/`). The main flow is a real live run with one throwaway guest order; the tracker segment was recorded on a local stack with an accelerated order simulator (`SIM_SPEED` env var) and is marked on screen as sped up. No events are fabricated.

Live backend URL (permanent, Render + Render Postgres): `https://twiggy-backend-pcij.onrender.com` → MCP endpoint `https://twiggy-backend-pcij.onrender.com/mcp`

> Note: DB is Neon free Postgres (no expiry; sleeps on idle, wakes on first query). `/healthz` is DB-free liveness and `/readyz` checks DB. Render free web services sleep after inactivity; keep-warm is handled by `.github/workflows/keepwarm.yml` (10-minute `/healthz` ping) and an UptimeRobot free HTTPS monitor (5-minute `/healthz` ping). Only one Render service is used (agent will be mounted inside the same FastAPI app to fit within the 750 free hours). Earlier Cloudflare quick tunnel is retired.

## Agent graph

Generated from `graph.get_graph().draw_mermaid()` (also saved at `docs/agent_graph.mmd`).

```mermaid
---
config:
  flowchart:
    curve: linear
---
graph TD;
	__start__([<p>__start__</p>]):::first
	router(router)
	clarifier(clarifier)
	search_agent(search_agent)
	cart_agent(cart_agent)
	verifier(verifier)
	preview_node(preview_node)
	confirmation_node(confirmation_node)
	order_node(order_node)
	tracking_node(tracking_node)
	__end__([<p>__end__</p>]):::last
	__start__ --> router;
	cart_agent -.-> __end__;
	cart_agent -.-> verifier;
	confirmation_node -.-> __end__;
	confirmation_node -.-> cart_agent;
	confirmation_node -.-> order_node;
	confirmation_node -.-> verifier;
	order_node -.-> __end__;
	order_node -.-> tracking_node;
	preview_node -.-> __end__;
	preview_node -.-> confirmation_node;
	router -.-> __end__;
	router -.-> cart_agent;
	router -.-> clarifier;
	router -.-> confirmation_node;
	router -.-> search_agent;
	router -.-> tracking_node;
	search_agent -.-> __end__;
	search_agent -.-> cart_agent;
	verifier -.-> __end__;
	verifier -.-> preview_node;
	clarifier --> __end__;
	tracking_node --> __end__;
	classDef default fill:#f2f0ff,line-height:1.2
	classDef first fill-opacity:0
	classDef last fill:#bfb6fc
```

## Tests

```bash
cd backend
python -m pytest tests -q
```
57 tests, all passing (0 skipped, 0 failing): unit rules (46 base dishes × 4 diets × 7 allergens, ETA, injection detector/sanitizer), REST API (auth, eval token, profile, search, menu, cart, confirmation, budget, high-value, isolation, lifecycle, DS cases), MCP integration via real MCP client against a live uvicorn subprocess (auth, schemas/annotations, full order flow, guardrails, closed restaurant, high-value, city probe, cross-city warning, seeding idempotency, concurrent clients).

Dataset validator: `python scripts/validate_dataset.py` → green.

## Contract & docs
- `docs/CONTRACT.md` — frozen MCP tool schemas, REST endpoints, `/api/eval/token`, error codes + hints.
- `docs/SSE_EVENTS.md` — draft SSE event contract for the Phase 6 agent/frontend.
- `ARCHITECTURE.md` — diagram, domain rules, guardrail layers, open-item decisions.
- `docs/agent_graph.mmd` — Mermaid diagram generated from `graph.get_graph().draw_mermaid()`.
- `docs/TRACE_FORMAT.md` — canonical agent trace/messages format.
- `docs/dataset_notes.md`, `docs/intent_classification.md`, `docs/DATA_BRIEF.md`, `docs/EDGE_CASES.md`, `docs/PLAN.md`.

## Limitations
- Live-demo chat caps (`AGENT_DAILY_IP_CAP`, `AGENT_DAILY_GLOBAL_CAP`) are in-memory per process and reset when the Render service restarts; they are not shared across multiple workers.
- Evals may hit provider daily quotas; 429-hit runs are recorded as infra failures separately from agent failures.

## Deploy notes
`Dockerfile` and `render.yaml` are included. Render/Railway/Fly free web services can run `uvicorn app.main:app --host 0.0.0.0 --port $PORT` with root dir `backend`. SQLite on ephemeral disk re-seeds on boot; use a persistent disk or Postgres `DATABASE_URL` for durable carts/orders. Keep the instance warm during judging.
