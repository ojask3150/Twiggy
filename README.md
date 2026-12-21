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

Live URL (permanent, Render + Render Postgres): `https://twiggy-backend-pcij.onrender.com` → MCP endpoint `https://twiggy-backend-pcij.onrender.com/mcp`

> Note: DB is Neon free Postgres (no expiry; sleeps on idle, wakes on first query). `/healthz` is DB-free liveness and `/readyz` checks DB. Render free web services sleep after inactivity; keep-warm is handled by `.github/workflows/keepwarm.yml` (10-minute `/healthz` ping) and an UptimeRobot free HTTPS monitor (5-minute `/healthz` ping). Only one Render service is used (agent will be mounted inside the same FastAPI app to fit within the 750 free hours). Earlier Cloudflare quick tunnel is retired.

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
- `docs/dataset_notes.md`, `docs/intent_classification.md`, `docs/DATA_BRIEF.md`, `docs/EDGE_CASES.md`, `docs/PLAN.md`.

## Deploy notes
`Dockerfile` and `render.yaml` are included. Render/Railway/Fly free web services can run `uvicorn app.main:app --host 0.0.0.0 --port $PORT` with root dir `backend`. SQLite on ephemeral disk re-seeds on boot; use a persistent disk or Postgres `DATABASE_URL` for durable carts/orders. Keep the instance warm during judging.
