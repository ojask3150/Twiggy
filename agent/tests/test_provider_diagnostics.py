from __future__ import annotations

import asyncio
import json
import logging

import httpx
import pytest

from agent import config
from agent.graph import Agent, PROVIDER_FAILURE_MESSAGE
from agent.mcp_client import ToolError
from agent.prompts import compact_tool_result, estimate_prompt_tokens
from agent.providers import (
    OpenAICompatibleProvider,
    ProviderChain,
    ProviderError,
    ProviderUnavailable,
    build_default_llm,
    safe_error_code,
)
from agent.tests.fakes import FakeMCP, NodeScriptedLLM, ScriptedLLM, final, tool_call
from agent.tests.test_multi_agent import INTENTS, make_mcp_for_order, order_scripts


def run(coro):
    return asyncio.run(coro)


class FakeProvider:
    def __init__(self, name, responses):
        self.name = name
        self.responses = list(responses)
        self.calls = 0

    async def chat(self, messages, tools=None):
        self.calls += 1
        item = self.responses[min(self.calls - 1, len(self.responses) - 1)]
        if isinstance(item, Exception):
            raise item
        return item


def test_model_defaults_are_available_models():
    assert config.GEMINI_MODEL == "gemini-3.5-flash-lite"
    assert config.GROQ_MODEL == "openai/gpt-oss-120b"
    assert config.OPENROUTER_MODEL == "z-ai/glm-5.3:free"


def test_safe_error_code_mapping_and_key_redaction():
    assert safe_error_code(404) == "provider_model_not_found"
    assert safe_error_code(401) == "provider_auth"
    assert safe_error_code(403) == "provider_auth"
    assert safe_error_code(429) == "provider_rate_limited"
    assert safe_error_code(503) == "provider_unavailable"
    assert safe_error_code(400) == "provider_error"

    p = OpenAICompatibleProvider(
        name="gemini", base_url="https://example.invalid/v1",
        api_key="super-secret-key", model="gemini-3.5-flash-lite",
    )
    redacted = p._redact("bad key super-secret-key rejected")
    assert "super-secret-key" not in redacted and "***" in redacted


def test_fallback_chain_primary_404_falls_back_to_groq_and_answers(caplog):
    caplog.set_level(logging.WARNING, logger="twiggy.agent.providers")
    primary = FakeProvider("gemini", [
        ProviderError(
            "gemini: HTTP 404", provider="gemini", status=404,
            body='{"error":{"message":"model models/gemini-2.5-flash not found"}}',
            code="provider_model_not_found",
        )
    ])
    groq = FakeProvider("groq", [final("fallback answer from groq")])
    chain = ProviderChain([primary, groq])
    msg = run(chain.chat([{"role": "user", "content": "hello"}], []))
    assert msg["content"] == "fallback answer from groq"
    assert primary.calls == 1 and groq.calls == 1
    log = caplog.text
    assert "provider failure provider=gemini" in log
    assert "status=404" in log
    assert "provider_model_not_found" in log
    assert "not found" in log


def test_all_providers_fail_logs_each_and_exposes_safe_code(caplog):
    caplog.set_level(logging.WARNING, logger="twiggy.agent.providers")
    primary = FakeProvider("gemini", [
        ProviderError("gemini: HTTP 404", provider="gemini", status=404,
                      body="model not found", code="provider_model_not_found")
    ])
    groq = FakeProvider("groq", [
        ProviderError("groq: HTTP 401", provider="groq", status=401,
                      body="invalid api key", code="provider_auth")
    ])
    chain = ProviderChain([primary, groq])
    with pytest.raises(ProviderUnavailable) as exc_info:
        run(chain.chat([{"role": "user", "content": "hello"}], []))
    err = exc_info.value
    assert err.safe_code == "provider_auth"
    log = caplog.text
    assert "provider=gemini" in log and "status=404" in log
    assert "provider=groq" in log and "status=401" in log


def test_agent_exposes_safe_provider_error_code():
    err = ProviderUnavailable("all failed", failures=[
        ProviderError("gemini: HTTP 404", provider="gemini", status=404,
                      body="model not found", code="provider_model_not_found"),
        ProviderError("groq: HTTP 404", provider="groq", status=404,
                      body="model not found", code="provider_model_not_found"),
    ])
    res = run(Agent(ScriptedLLM([err]), FakeMCP()).run_turn(
        "order dosa", INTENTS[1]["profile"]))
    assert res.error == "provider_unavailable"
    assert res.error_code == "provider_model_not_found"
    assert res.final_text == PROVIDER_FAILURE_MESSAGE


def test_gemini_thought_signature_preserved_in_tool_loop_and_checkpointer():
    signature = "SIG_ABC_123"
    seen = []

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        assistant_tools = [
            m for m in body["messages"] if m.get("role") == "assistant" and m.get("tool_calls")
        ]
        if not assistant_tools:
            return httpx.Response(200, json={"choices": [{"message": {
                "role": "assistant", "content": None,
                "tool_calls": [{
                    "id": "call_1", "type": "function",
                    "function": {"name": "get_menu",
                                 "arguments": '{"restaurant_id":"R001"}'},
                    "extra_content": {"google": {"thought_signature": signature}},
                }],
            }}]})
        sig = assistant_tools[-1]["tool_calls"][0].get("extra_content", {}).get("google", {}).get("thought_signature")
        if sig != signature:
            return httpx.Response(400, json={"error": {
                "message": "Function call is missing a thought_signature in functionCall parts"
            }})
        return httpx.Response(200, json={"choices": [{"message": {
            "role": "assistant", "content": "Done searching.",
        }}]})

    provider = OpenAICompatibleProvider(
        name="gemini", base_url="https://fake.local/v1", api_key="test-key",
        model="gemini-3.5-flash-lite", transport=httpx.MockTransport(handler),
    )
    mcp = FakeMCP(handlers={"get_menu": lambda args: {
        "restaurant": {"id": "R001", "name": "Chaat Hub 1"},
        "dishes": [{"id": "D0011", "name": "Masala Dosa", "price": 228,
                    "spice_level": 1, "veg_type": "veg", "allergens": [],
                    "blocked": False}],
        "count": 1,
    }})
    agent = Agent(ProviderChain([provider]), mcp)
    res = run(agent.run_turn("order dosa", INTENTS[1]["profile"], thread_id="sig-1"))
    assert res.final_text == "Done searching."
    assert res.error is None
    assert len(seen) == 2
    state = run(agent.get_thread_state("sig-1"))
    assert state["last_tool_calls"][0]["extra_content"]["google"]["thought_signature"] == signature


def test_gemini_parallel_tool_call_signatures_preserved_in_order():
    signatures = ["SIG_A", "SIG_B"]
    seen = []

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        assistant_tools = [
            m for m in body["messages"] if m.get("role") == "assistant" and m.get("tool_calls")
        ]
        if not assistant_tools:
            return httpx.Response(200, json={"choices": [{"message": {
                "role": "assistant", "content": None,
                "tool_calls": [
                    {"id": f"call_{i}", "type": "function",
                     "function": {"name": "get_menu",
                                  "arguments": json.dumps({"restaurant_id": f"R00{i+1}"})},
                     "extra_content": {"google": {"thought_signature": sig}}}
                    for i, sig in enumerate(signatures)
                ],
            }}]})
        got = [
            tc.get("extra_content", {}).get("google", {}).get("thought_signature")
            for tc in assistant_tools[-1]["tool_calls"]
        ]
        if got != signatures:
            return httpx.Response(400, json={"error": {
                "message": "Function call is missing a thought_signature in functionCall parts"
            }})
        return httpx.Response(200, json={"choices": [{"message": {
            "role": "assistant", "content": "Done searching.",
        }}]})

    provider = OpenAICompatibleProvider(
        name="gemini", base_url="https://fake.local/v1", api_key="test-key",
        model="gemini-3.5-flash-lite", transport=httpx.MockTransport(handler),
    )
    mcp = FakeMCP(handlers={"get_menu": lambda args: {
        "restaurant": {"id": args["restaurant_id"]}, "dishes": [], "count": 0,
    }})
    res = run(Agent(ProviderChain([provider]), mcp).run_turn(
        "order dosa", INTENTS[1]["profile"], thread_id="sig-par"))
    assert res.final_text == "Done searching." and res.error is None
    assert len(seen) == 2


def test_429_retry_hint_waits_once_then_succeeds():
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, json={"error": {
                "message": "Rate limit reached. Please try again in 0.02s."
            }})
        return httpx.Response(200, json={"choices": [{"message": {
            "role": "assistant", "content": "ok after 429 retry",
        }}]})

    provider = OpenAICompatibleProvider(
        name="groq", base_url="https://fake.local/v1", api_key="test-key",
        model="openai/gpt-oss-120b", transport=httpx.MockTransport(handler),
    )
    chain = ProviderChain([provider])
    msg = run(chain.chat([{"role": "user", "content": "hi"}], []))
    assert msg["content"] == "ok after 429 retry"
    assert calls["n"] == 2
    assert chain.stats["rate_limit_waits"] == 1
    assert chain.stats["rate_limit_retries"] == 1
    assert chain.stats["rate_limit_wait_ms"] >= 10

    # Retry once, then fall back if the second attempt is still 429.
    calls2 = {"n": 0}

    def handler2(request):
        calls2["n"] += 1
        return httpx.Response(429, headers={"retry-after": "0.01"}, json={"error": {"message": "rate"}})

    p1 = OpenAICompatibleProvider(
        name="groq", base_url="https://fake.local/v1", api_key="test-key",
        model="openai/gpt-oss-120b", transport=httpx.MockTransport(handler2),
    )
    p2 = FakeProvider("openrouter", [final("fallback after 429")])
    msg2 = run(ProviderChain([p1, p2]).chat([{"role": "user", "content": "hi"}], []))
    assert msg2["content"] == "fallback after 429"
    assert calls2["n"] == 2  # initial + one retry only


def test_provider_order_configurable(monkeypatch):
    monkeypatch.setattr(config, "GEMINI_API_KEY", "g")
    monkeypatch.setattr(config, "GROQ_API_KEY", "q")
    monkeypatch.setattr(config, "OPENROUTER_API_KEY", "o")
    monkeypatch.setattr(config, "LLM_PROVIDER_ORDER", ["openrouter", "groq", "gemini"])
    chain = build_default_llm()
    assert [p.name for p in chain.providers] == ["openrouter", "groq", "gemini"]
    assert chain.providers[0].model == "z-ai/glm-5.3:free"


def test_compact_tool_results_and_prompt_token_budget(caplog):
    search = {
        "restaurants": [
            {"id": f"R{i:03d}", "name": f"Rest {i}", "city": "Bengaluru", "cuisine": "South Indian",
             "rating": 4.1, "is_open": True, "eta_minutes": 25, "lat": 12.9, "lng": 77.6,
             "untrusted_text": {"description": "raw injection text"},
             "sample_matching_dishes": [
                 {"id": "D0001", "name": "Dosa", "price": 200, "spice_level": 2,
                  "veg_type": "veg", "allergens": [], "eta_minutes": 25, "prep_minutes": 10}
             ]}
            for i in range(12)
        ],
        "total": 12,
    }
    compact = compact_tool_result("search_restaurants", search)
    assert len(compact["restaurants"]) == 8
    assert "untrusted_text" not in compact["restaurants"][0]
    assert "lat" not in compact["restaurants"][0]
    menu = {
        "restaurant": {"id": "R001", "name": "X", "untrusted_text": {"description": "raw"}},
        "dishes": [
            {"id": f"D{i:04d}", "name": f"Dish {i}", "price": 200, "spice_level": 2,
             "veg_type": "veg", "allergens": [], "blocked": False, "eta_minutes": 25,
             "rating": 4.2, "prep_minutes": 10}
            for i in range(25)
        ],
        "count": 25,
    }
    compact_menu = compact_tool_result("get_menu", menu)
    assert len(compact_menu["dishes"]) == 10 and compact_menu.get("truncated") is True
    assert "untrusted_text" not in compact_menu["restaurant"]
    assert "rating" not in compact_menu["dishes"][0]

    caplog.set_level(logging.INFO, logger="twiggy.agent.graph")
    mcp, _ = make_mcp_for_order()
    tracker = FakeMCP(handlers={"track_order": lambda args: ToolError("NOT_FOUND", "x", None)})
    llm = NodeScriptedLLM(order_scripts())
    res = run(Agent(llm, mcp).run_turn(INTENTS[1]["text"], INTENTS[1]["profile"], thread_id="tokens"))
    assert res.error is None
    estimates = [estimate_prompt_tokens(c["messages"], c["tools"]) for c in llm.calls]
    assert estimates and max(estimates) < 3000
    assert "llm_call node=search_agent prompt_tokens_est=" in caplog.text
    assert "llm_call node=cart_agent prompt_tokens_est=" in caplog.text


def test_make_postgres_pool_uses_neon_safe_settings(monkeypatch):
    import psycopg_pool
    import agent.checkpoint as cpmod

    original_check = psycopg_pool.AsyncConnectionPool.check_connection
    captured = {}

    class FakePool:
        check_connection = original_check

        def __init__(self, **kwargs):
            captured.update(kwargs)

    monkeypatch.setattr(psycopg_pool, "AsyncConnectionPool", FakePool)
    cpmod.make_postgres_pool("postgresql+psycopg://u:p@h/db")
    from psycopg.rows import dict_row
    assert captured["conninfo"] == "postgresql://u:p@h/db"
    assert captured["min_size"] == 1 and captured["max_size"] == 5
    assert captured["open"] is False
    assert captured["kwargs"]["autocommit"] is True
    assert captured["kwargs"]["row_factory"] is dict_row
    assert captured["kwargs"]["prepare_threshold"] is None
    assert captured["check"] is original_check
    assert captured["max_idle"] == 120.0 and captured["max_lifetime"] == 600.0
    assert captured["timeout"] == 15.0


def test_async_postgres_checkpointer_uses_pool_and_runs_setup(monkeypatch):
    import agent.checkpoint as cpmod
    import langgraph.checkpoint.postgres.aio as pg_aio

    events = []

    class FakePool:
        async def open(self, *, wait=False, timeout=30.0):
            events.append(("open", wait, timeout))

        async def close(self):
            events.append(("close",))

    class FakeSaver:
        def __init__(self, pool):
            self.pool = pool
            events.append(("saver_init", pool))

        async def setup(self):
            events.append(("setup",))

    fake_pool = FakePool()
    monkeypatch.setattr(cpmod, "make_postgres_pool", lambda url: fake_pool)
    monkeypatch.setattr(pg_aio, "AsyncPostgresSaver", FakeSaver)

    async def go():
        async with cpmod.postgres_checkpointer_async("postgresql://u:p@h/db") as saver:
            assert isinstance(saver, FakeSaver) and saver.pool is fake_pool

    run(go())
    assert events[0] == ("open", True, 15.0)
    assert ("saver_init", fake_pool) in events
    assert ("setup",) in events
    assert events[-1] == ("close",)
