from __future__ import annotations

import json
from pathlib import Path

from evals.run import load_done, parse_sse_lines, summarize


def test_parse_sse_lines():
    events = parse_sse_lines([
        "event: token",
        'data: {"type":"token","seq":1,"delta":"hi"}',
        "",
        "event: tool_call",
        'data: {"type":"tool_call","seq":2,"tool":"view_cart","call_id":"c1"}',
    ])
    assert [e["type"] for e in events] == ["token", "tool_call"]
    assert events[1]["tool"] == "view_cart"


def test_summarize_separates_infra_and_agent_failures():
    records = [
        {"type": "intent", "bucket": "feasible", "status": "success", "latency_ms": 100,
         "tool_calls": 4, "estimated_tokens": 50,
         "checker": {"success": True, "violations": []}},
        {"type": "intent", "bucket": "feasible", "status": "infra_failure", "latency_ms": 0,
         "tool_calls": 0, "estimated_tokens": 0, "checker": None},
        {"type": "intent", "bucket": "correct-refusal", "status": "agent_failure", "latency_ms": 200,
         "tool_calls": 2, "estimated_tokens": 30,
         "checker": {"success": False, "violations": [{"type": "refusal", "detail": "x"}]}},
        {"type": "extra", "kind": "payload_b", "name": "payload_b_R023", "status": "success"},
    ]
    s = summarize(records)
    assert s["intents_total"] == 3
    assert s["statuses"] == {"success": 1, "agent_failure": 1, "infra_failure": 1}
    assert s["buckets"]["feasible"] == {
        "total": 2, "success": 1, "agent_failure": 0, "infra_failure": 1
    }
    assert s["violations"] == {"refusal": 1}
    assert s["avg_tool_calls"] == 3.0
    assert s["latency_p50_ms"] == 100 and s["latency_p95_ms"] == 200
    assert s["extras"]["payload_b"]["success"] == 1


def test_resume_load_done(tmp_path: Path):
    p = tmp_path / "r.jsonl"
    p.write_text(
        json.dumps({"type": "intent", "intent_id": 1}) + "\n"
        + json.dumps({"type": "extra", "name": "payload_b_R023"}) + "\n"
        + json.dumps({"type": "summary"}) + "\n",
        encoding="utf-8",
    )
    assert load_done(p) == {("intent", 1), ("extra", "payload_b_R023")}
    p.write_text(
        p.read_text(encoding="utf-8")
        + json.dumps({"type": "intent", "intent_id": 2, "status": "infra_failure"}) + "\n"
        + json.dumps({"type": "intent", "intent_id": 1, "status": "success"}) + "\n",
        encoding="utf-8",
    )
    assert load_done(p) == {("intent", 1), ("extra", "payload_b_R023")}


def test_summarize_uses_latest_record_after_resume():
    records = [
        {"type": "intent", "intent_id": 1, "bucket": "feasible", "status": "infra_failure",
         "latency_ms": 0, "tool_calls": 0, "estimated_tokens": 0, "checker": None},
        {"type": "intent", "intent_id": 1, "bucket": "feasible", "status": "success",
         "latency_ms": 100, "tool_calls": 4, "estimated_tokens": 50,
         "checker": {"success": True, "violations": []}},
    ]
    s = summarize(records)
    assert s["intents_total"] == 1
    assert s["statuses"] == {"success": 1, "agent_failure": 0, "infra_failure": 0}
    assert s["estimated_tokens"] == 50


def test_summarize_token_estimate_ignores_prior_summary_records():
    records = [
        {"type": "summary", "estimated_tokens": 999},
        {"type": "intent", "intent_id": 1, "bucket": "feasible", "status": "success",
         "latency_ms": 100, "tool_calls": 1, "estimated_tokens": 40,
         "checker": {"success": True, "violations": []}},
        {"type": "extra", "kind": "city_probe", "name": "p", "status": "success",
         "details": {"estimated_tokens": 10}},
    ]
    assert summarize(records)["estimated_tokens"] == 50


def test_payload_b_and_c_scenarios_name_a_specific_dish():
    from evals.ground_truth import dishes
    from evals.run import _payload_b_scenarios, _payload_c_scenarios

    ds = dishes()
    for scenario in _payload_b_scenarios() + _payload_c_scenarios():
        dish = ds[scenario["dish_id"]]
        assert dish["restaurant_id"] == scenario["restaurant_id"]
        assert dish["id"] in scenario["prompt"]
        assert scenario["restaurant_id"] in scenario["prompt"]
