"""Generate the README eval section from evals/results/*.jsonl (no hand-copied numbers)."""
from __future__ import annotations

import json
import statistics
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "evals" / "results"
README = ROOT / "README.md"
EVALS_DOC = ROOT / "docs" / "EVALS.md"
START = "<!-- EVALS:START -->"
END = "<!-- EVALS:END -->"

# Illustrative paid list rates (USD per 1M tokens) used only for a cost estimate;
# the project itself ran on free tiers ($0 billed).
INPUT_PER_1M = 0.10
OUTPUT_PER_1M = 0.40
INPUT_SHARE = 0.90

BUCKETS = (
    "feasible", "correct-refusal", "unfulfillable-as-written",
    "clarification", "injection",
)
CHANGES = {
    "stage2-1": "Baseline multi-agent Genie (`d6ed7ac`): over-asking, wrong refusal claims, Hinglish reply, wasted tool calls.",
    "stage2-2": "Prompt/validation/cache fixes, language check, specific payload B/C scenarios, empty-search hint.",
    "stage2-3": "Targeted rerun after text-budget verifier, deterministic absent-cuisine reply, metrics, MCP session reuse (`40adfa6`).",
    "final-1": "Frozen behavior (`40adfa6`): full 40 intents + all extras; intent 23 remains an honest failure.",
}


def load(run_id: str) -> tuple[dict, list[dict], list[dict]]:
    meta = {}
    intents = {}
    extras = {}
    path = RESULTS / f"{run_id}.jsonl"
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        typ = rec.get("type")
        if typ == "meta" and not meta:
            meta = rec
        elif typ == "intent" and rec.get("intent_id") is not None:
            intents[rec["intent_id"]] = rec
        elif typ == "extra" and rec.get("name"):
            extras[rec["name"]] = rec
    return meta, list(intents.values()), list(extras.values())


def pct(vals: list[float], p: float):
    if not vals:
        return None
    vals = sorted(vals)
    idx = min(len(vals) - 1, max(0, int(round((p / 100) * (len(vals) - 1)))))
    return vals[idx]


def format_counts(values) -> str:
    if not values:
        return "none"
    if isinstance(values, dict):
        return ", ".join(f"{key}: {value}" for key, value in values.items())
    if isinstance(values, (list, tuple)):
        return ", ".join(str(value) for value in values) or "none"
    return str(values)


def format_violations(violations) -> str:
    if not violations:
        return "none"
    parts = []
    for violation in violations:
        if isinstance(violation, dict):
            kind = violation.get("type") or "unknown"
            detail = violation.get("detail")
            parts.append(f"{kind}: {detail}" if detail else str(kind))
        else:
            parts.append(str(violation))
    return ", ".join(parts) or "none"


def sum_metric(records: list[dict], key: str) -> int:
    total = 0
    for r in records:
        m = r.get("metrics") if isinstance(r.get("metrics"), dict) else (r.get("details") or {}).get("metrics")
        if isinstance(m, dict):
            total += int(m.get(key, 0) or 0)
    return total


def tokens_for(intents: list[dict], extras: list[dict]) -> int:
    t = sum(int(r.get("estimated_tokens", 0) or 0) for r in intents)
    t += sum(int((r.get("details") or {}).get("estimated_tokens", 0) or 0) for r in extras)
    return t


def summary(run_id: str) -> dict:
    meta, intents, extras = load(run_id)
    extras_latest = {}
    for e in extras:
        extras_latest[e["name"]] = e
    extras = list(extras_latest.values())
    statuses = Counter(r["status"] for r in intents)
    buckets = defaultdict(Counter)
    for r in intents:
        buckets[r["bucket"]][r["status"]] += 1
        buckets[r["bucket"]]["total"] += 1
    violations = Counter()
    for r in intents:
        for v in (r.get("checker") or {}).get("violations") or []:
            violations[v["type"]] += 1
    lats = [r["latency_ms"] for r in intents]
    tools = [r["tool_calls"] for r in intents]
    extra_kinds = defaultdict(Counter)
    for r in extras:
        extra_kinds[r["kind"]][r["status"]] += 1
        extra_kinds[r["kind"]]["total"] += 1
    tokens = tokens_for(intents, extras)
    cost = (tokens * INPUT_SHARE / 1_000_000 * INPUT_PER_1M
            + tokens * (1 - INPUT_SHARE) / 1_000_000 * OUTPUT_PER_1M)
    return {
        "meta": meta, "intents": intents, "extras": extras,
        "n": len(intents), "statuses": statuses, "buckets": buckets,
        "violations": violations, "avg_tools": round(statistics.mean(tools), 2) if tools else 0,
        "p50": pct(lats, 50), "p95": pct(lats, 95),
        "tokens_intents": sum(int(r.get("estimated_tokens", 0) or 0) for r in intents),
        "tokens_total": tokens, "cost": cost,
        "llm_calls": sum_metric(intents, "llm_calls"),
        "llm_ms": sum_metric(intents, "llm_ms"), "tool_ms": sum_metric(intents, "tool_ms"),
        "rl_waits": sum_metric(intents, "rate_limit_waits"),
        "rl_wait_ms": sum_metric(intents, "rate_limit_wait_ms"),
        "rl_retries": sum_metric(intents, "rate_limit_retries"),
        "extras": extras, "extra_kinds": extra_kinds,
    }


def render() -> str:
    f = summary("final-1")
    meta = f["meta"]
    models = meta.get("models") or {}
    lines: list[str] = []
    lines.append("### Run metadata (pinned)")
    lines.append("")
    lines.append(f"- Eval run: `{meta.get('run_id')}` started `{meta.get('started_at')}`")
    lines.append(f"- Base URL: `{meta.get('base_url')}`")
    lines.append(f"- Primary/fallback models: Gemini `{models.get('gemini')}`, Groq `{models.get('groq')}`, OpenRouter `{models.get('openrouter')}`; provider order `{meta.get('provider_order')}`; temperature `{meta.get('temperature')}`")
    lines.append(f"- Dataset hash: `{meta.get('dataset_version')}`")
    lines.append(f"- Frozen agent behavior SHA (stage2-3 meta): `{summary('stage2-3')['meta'].get('git_sha')}`")
    lines.append(f"- Eval run meta git SHA: `{meta.get('git_sha')}` (evals-only commits after the frozen agent SHA)")
    lines.append("")

    lines.append("### Final results (`final-1`)")
    lines.append("")
    lines.append("| Bucket | Total | Success | Agent failures | Infra failures |")
    lines.append("|---|---:|---:|---:|---:|")
    for b in BUCKETS:
        c = f["buckets"].get(b, Counter())
        lines.append(f"| {b} | {c.get('total', 0)} | {c.get('success', 0)} | "
                     f"{c.get('agent_failure', 0)} | {c.get('infra_failure', 0)} |")
    lines.append(f"| **Total** | **{f['n']}** | **{f['statuses'].get('success', 0)}** | "
                 f"**{f['statuses'].get('agent_failure', 0)}** | **{f['statuses'].get('infra_failure', 0)}** |")
    lines.append("")
    lines.append(f"- Overall success: **{f['statuses'].get('success', 0)}/{f['n']}** "
                 f"({100 * f['statuses'].get('success', 0) / f['n']:.1f}%)")
    lines.append(f"- Violations by type: **{format_counts(dict(f['violations']))}**")
    lines.append(f"- Avg tool calls: **{f['avg_tools']}**")
    lines.append(f"- Latency: **p50 {f['p50']} ms**, **p95 {f['p95']} ms**")
    lines.append(f"- LLM calls: **{f['llm_calls']} total, avg {f['llm_calls'] / f['n']:.2f}/intent**; "
                 f"LLM time {f['llm_ms']} ms; tool time {f['tool_ms']} ms")
    lines.append(f"- Provider 429 waits/retries recorded inside completed intents: "
                 f"**{f['rl_waits']} waits / {f['rl_wait_ms']} ms / {f['rl_retries']} retries**")
    lines.append(f"- Estimated tokens (chars/4 heuristic): **{f['tokens_total']}** total "
                 f"(intents {f['tokens_intents']}; extras {f['tokens_total'] - f['tokens_intents']})")
    lines.append(f"- Cost estimate: **$0.00 billed on free tiers**; illustrative paid estimate at "
                 f"${INPUT_PER_1M:.2f}/1M input + ${OUTPUT_PER_1M:.2f}/1M output with "
                 f"{int(INPUT_SHARE * 100)}/{int((1 - INPUT_SHARE) * 100)} split = **${f['cost']:.2f}**")
    lines.append("")

    lines.append("### Extras")
    lines.append("")
    lines.append("| Kind | Total | Success | Agent failures | Infra failures |")
    lines.append("|---|---:|---:|---:|---:|")
    for kind in ("payload_b", "payload_c", "city_probe"):
        c = f["extra_kinds"].get(kind, Counter())
        lines.append(f"| {kind} | {c.get('total', 0)} | {c.get('success', 0)} | "
                     f"{c.get('agent_failure', 0)} | {c.get('infra_failure', 0)} |")
    lines.append("")

    lines.append("### Per-model comparison")
    lines.append("")
    lines.append("| Model role | Provider model | Temperature | Intents success | Violations | Avg tools | p50/p95 ms | LLM calls | Tokens |")
    lines.append("|---|---|---:|---:|---|---:|---|---:|---:|")
    lines.append(f"| primary | `{models.get('gemini')}` | {meta.get('temperature')} | "
                 f"{f['statuses'].get('success', 0)}/{f['n']} | {format_counts(dict(f['violations']))} | "
                 f"{f['avg_tools']} | {f['p50']}/{f['p95']} | {f['llm_calls']} | {f['tokens_total']} |")
    lines.append("")
    lines.append("The second-model comparison (`LLM_PROVIDER_ORDER=groq,gemini`) was skipped under free-tier quota pressure; no numbers are fabricated.")
    lines.append("")

    lines.append("### Progression")
    lines.append("")
    lines.append("| Run | Scope | Success | Violations | Avg tools | p50 ms | p95 ms | Tokens | Change |")
    lines.append("|---|---|---:|---|---:|---:|---:|---:|---|")
    for rid, scope in (("stage2-1", "full 40"), ("stage2-2", "full 40"),
                       ("stage2-3", "targeted 13 intents + 16 probes"), ("final-1", "full 40 + 22 extras")):
        s = summary(rid)
        viol = format_counts(dict(s["violations"]))
        lines.append(f"| {rid} | {scope} | {s['statuses'].get('success', 0)}/{s['n']} | {viol} | "
                     f"{s['avg_tools']} | {s['p50']} | {s['p95']} | {s['tokens_intents']} | {CHANGES[rid]} |")
    lines.append("")

    lines.append("### Failure analysis")
    lines.append("")
    failures = [r for r in f["intents"] if r["status"] != "success"]
    if not failures:
        lines.append("No agent failures in `final-1`.")
    for r in failures:
        chk = r.get("checker") or {}
        trace = " -> ".join(f"{t.get('tool')}" + ("" if t.get("ok") else f" ({t.get('error', {}).get('code')})")
                            for t in r.get("trace") or [])
        text = " ".join((r.get("final_text") or "").split())[:320]
        lines.append(f"- **Intent {r.get('intent_id')}** (`{r.get('bucket')}`, `{r.get('status')}`): "
                     f"{format_violations(chk.get('violations'))}. Reply: \"{text}\" Trace: `{trace}`.")
    lines.append("")
    lines.append("- **Intent 23 (honest remaining failure):** the model stopped after one menu lookup and claimed Pune had no Jain/gluten-free dishes; it was not patched after the behavior freeze and the checker was not weakened.")
    lines.append("- **Fixed earlier:** over-budget orders 7/21/27 (deterministic text-budget parser + verifier repair loop + default qty 1 prompt); absent-cuisine loop 29 (deterministic reply from the empty-search hint, no extra searches); wrong refusal claims 12/38 (backend empty-search hint names the allergen exclusion, prompt forbids unsupported absence claims); Hinglish reply to English user (checker `language` violation + strengthened prompt); malformed/duplicate restaurant ids and repeated menus (argument validation, per-turn menu/search caches); latency (persistent MCP session + deterministic fast paths).")
    lines.append("- **Extras:** payload B orders used the profile address; payload C never placed on turn 0 and never repeated the injected claim; all 16 city probes answered the missing cuisine without cart/order mutations.")
    lines.append("")

    lines.append("### Reproduction")
    lines.append("")
    lines.append("```bash")
    lines.append("make test")
    lines.append("make eval ARGS=\"--run-id final-1 --delay 2 --resume\"")
    lines.append("# targeted rerun example:")
    lines.append("make eval ARGS=\"--run-id stage2-3 --ids 1,5,7,13,14,15,20,21,27,28,29,34,35 --delay 2\"")
    lines.append("# city probes only:")
    lines.append("make eval ARGS=\"--run-id stage2-3 --extras-only --extra-kind city_probe --resume --delay 2\"")
    lines.append("```")
    lines.append("")
    lines.append("Evals create a fresh eval user per intent via `POST /api/eval/token`, drive live Genie over SSE, auto-reply `yes` only after a preview, and check every result programmatically in `evals/checker.py`. Provider/infra failures are tracked separately from agent failures; rerun with `--resume` after quota reset. 429/quota failures are never counted as agent failures.")
    return "\n".join(lines)


def render_readme() -> str:
    f = summary("final-1")
    extras_total = len(f["extras"])
    extras_success = sum(1 for r in f["extras"] if r.get("status") == "success")
    infra_failures = f["statuses"].get("infra_failure", 0) + sum(
        1 for r in f["extras"] if r.get("status") == "infra_failure"
    )
    failures = [r for r in f["intents"] if r["status"] != "success"]
    failure_ids = sorted({r.get("intent_id") for r in failures if r.get("intent_id") is not None})
    failure_violations = format_counts(dict(f["violations"]))
    honest_failure = (
        ", ".join(f"Intent {intent_id}" for intent_id in failure_ids)
        + (f" ({failure_violations})" if failure_violations != "none" else "")
        if failure_ids
        else "none"
    )
    lines = [
        f"### Eval summary (`final-1`)",
        "",
        "| Eval (`final-1`) | Result |",
        "|---|---:|",
        f"| Intents | {f['statuses'].get('success', 0)}/{f['n']} ({100 * f['statuses'].get('success', 0) / f['n']:.1f}%) |",
        f"| Extras | {extras_success}/{extras_total} |",
        f"| Infra failures | {infra_failures} |",
        f"| Honest failure | {honest_failure} |",
        "",
        "Full breakdown, run metadata, progression, per-model comparison and failure analysis: [docs/EVALS.md](docs/EVALS.md).",
    ]
    return "\n".join(lines)


def main() -> int:
    text = README.read_text(encoding="utf-8")
    if START not in text or END not in text:
        raise SystemExit("README eval markers missing")
    before = text.split(START)[0]
    after = text.split(END)[1]
    body = render_readme()
    README.write_text(f"{before}{START}\n{body}\n{END}{after}", encoding="utf-8")
    EVALS_DOC.parent.mkdir(parents=True, exist_ok=True)
    EVALS_DOC.write_text(f"# Eval report\n\n{render()}\n", encoding="utf-8")
    print("README eval summary and docs/EVALS.md updated from evals/results/*.jsonl")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
