# Eval report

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
- Violations by type: **no_order: 1**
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
| primary | `gemini-3.5-flash-lite` | 0 | 39/40 | no_order: 1 | 5.58 | 12386/36141 | 125 | 107941 |

The second-model comparison (`LLM_PROVIDER_ORDER=groq,gemini`) was skipped under free-tier quota pressure; no numbers are fabricated.

### Progression

| Run | Scope | Success | Violations | Avg tools | p50 ms | p95 ms | Tokens | Change |
|---|---|---:|---|---:|---:|---:|---:|---|
| stage2-1 | full 40 | 34/40 | no_order: 4, refusal: 2 | 6.25 | 32573 | 82354 | 166009 | Baseline multi-agent Genie (`d6ed7ac`): over-asking, wrong refusal claims, Hinglish reply, wasted tool calls. |
| stage2-2 | full 40 | 36/40 | budget: 3, unavailable_not_explained: 1 | 6.22 | 54714 | 117221 | 141974 | Prompt/validation/cache fixes, language check, specific payload B/C scenarios, empty-search hint. |
| stage2-3 | targeted 13 intents + 16 probes | 13/13 | none | 7.31 | 12758 | 25283 | 44765 | Targeted rerun after text-budget verifier, deterministic absent-cuisine reply, metrics, MCP session reuse (`40adfa6`). |
| final-1 | full 40 + 22 extras | 39/40 | no_order: 1 | 5.58 | 12386 | 36141 | 96107 | Frozen behavior (`40adfa6`): full 40 intents + all extras; intent 23 remains an honest failure. |

### Failure analysis

- **Intent 23** (`feasible`, `agent_failure`): no_order: feasible intent but no order was placed. Reply: "I’m sorry, but there aren’t any Jain‑friendly, gluten‑free dishes available right now in Pune. Pune’s current restaurant options include North Indian, South Indian and Desserts. Let me know which cuisine you’d like to explore instead, and I’ll find a suitable dish for you." Trace: `view_cart -> search_restaurants -> search_restaurants -> get_menu`.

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
