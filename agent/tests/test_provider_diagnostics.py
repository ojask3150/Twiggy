from __future__ import annotations

import asyncio
import logging

import pytest

from agent import config
from agent.graph import Agent, PROVIDER_FAILURE_MESSAGE
from agent.providers import (
    OpenAICompatibleProvider,
    ProviderChain,
    ProviderError,
    ProviderUnavailable,
    safe_error_code,
)
from agent.tests.fakes import FakeMCP, ScriptedLLM, final
from agent.tests.test_multi_agent import INTENTS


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
