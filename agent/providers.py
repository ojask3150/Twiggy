"""OpenAI-compatible LLM providers with fallback and malformed-JSON retry."""
from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

import httpx

from . import config
from .prompts import estimate_prompt_tokens

logger = logging.getLogger("twiggy.agent.providers")


class MalformedToolCall(Exception):
    pass


def safe_error_code(status: int | None) -> str:
    if status in (401, 403):
        return "provider_auth"
    if status == 404:
        return "provider_model_not_found"
    if status == 429:
        return "provider_rate_limited"
    if status is not None and status >= 500:
        return "provider_unavailable"
    return "provider_error"


class ProviderError(Exception):
    def __init__(self, message: str, *, provider: str | None = None,
                 status: int | None = None, body: str = "", code: str = "provider_error",
                 retry_after: float | None = None):
        super().__init__(message)
        self.provider = provider
        self.status = status
        self.body = body
        self.code = code
        self.retry_after = retry_after

    @property
    def safe_code(self) -> str:
        return self.code or "provider_error"


class ProviderUnavailable(ProviderError):
    def __init__(self, message: str = "all LLM providers failed", failures: list | None = None):
        super().__init__(message, code="provider_unavailable")
        self.failures = list(failures or [])

    @property
    def safe_code(self) -> str:
        codes = [f.code for f in self.failures if isinstance(f, ProviderError)]
        if codes:
            if len(set(codes)) == 1:
                return codes[0]
            for code in (
                "provider_auth", "provider_model_not_found", "provider_rate_limited",
                "provider_unavailable", "provider_error",
            ):
                if code in codes:
                    return code
        return self.code


def parse_tool_call(tc: dict) -> dict:
    """Validate one OpenAI tool_call and return {id, name, arguments(dict)}."""
    if not isinstance(tc, dict):
        raise MalformedToolCall("tool call is not an object")
    fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
    name = fn.get("name") or tc.get("name")
    if not isinstance(name, str) or not name.strip():
        raise MalformedToolCall("tool call is missing function name")
    raw_args = fn.get("arguments", tc.get("arguments", {}))
    if raw_args is None:
        args = {}
    elif isinstance(raw_args, dict):
        args = raw_args
    elif isinstance(raw_args, str):
        raw = raw_args.strip()
        if not raw:
            args = {}
        else:
            try:
                args = json.loads(raw)
            except Exception as exc:
                raise MalformedToolCall(f"tool call arguments are not valid JSON: {exc}") from exc
    else:
        raise MalformedToolCall("tool call arguments must be a JSON object")
    if not isinstance(args, dict):
        raise MalformedToolCall("tool call arguments must be a JSON object")
    call_id = tc.get("id") or f"call_{name}"
    return {"id": str(call_id), "name": name.strip(), "arguments": args, "raw": tc}


def validate_message(message: dict) -> list[dict]:
    if not isinstance(message, dict):
        raise MalformedToolCall("LLM response is not an object")
    tool_calls = message.get("tool_calls") or []
    if not isinstance(tool_calls, list):
        raise MalformedToolCall("tool_calls must be a list")
    return [parse_tool_call(tc) for tc in tool_calls]


class OpenAICompatibleProvider:
    def __init__(
        self,
        *,
        name: str,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = config.LLM_TIMEOUT_SECONDS,
        extra_headers: dict | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.extra_headers = extra_headers or {}
        self.transport = transport

    def _redact(self, text: str) -> str:
        text = text or ""
        if self.api_key:
            text = text.replace(self.api_key, "***")
        return " ".join(text.split())[:300]

    @staticmethod
    def _retry_after(resp: httpx.Response, body: str) -> float | None:
        header = resp.headers.get("retry-after")
        if header:
            try:
                return max(0.0, float(header))
            except Exception:
                pass
        m = re.search(r"try again in\s+([\d.]+)\s*(ms|s)", body or "", re.I)
        if m:
            value = float(m.group(1))
            return value / 1000.0 if m.group(2).lower() == "ms" else value
        m = re.search(r"retry[- ]after[^\d]*([\d.]+)", body or "", re.I)
        if m:
            return max(0.0, float(m.group(1)))
        return None

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        if not self.api_key:
            raise ProviderError(
                f"{self.name}: API key missing", provider=self.name,
                status=None, body="API key missing", code="provider_auth",
            )
        headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}
        headers.update(self.extra_headers)
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": config.LLM_TEMPERATURE,
        }
        if tools:
            payload["tools"] = tools
        try:
            client_kwargs: dict[str, Any] = {"timeout": self.timeout}
            if self.transport is not None:
                client_kwargs["transport"] = self.transport
            async with httpx.AsyncClient(**client_kwargs) as client:
                resp = await client.post(
                    f"{self.base_url}/chat/completions", headers=headers, json=payload
                )
            if resp.status_code >= 400:
                body = self._redact(resp.text or "")
                retry_after = self._retry_after(resp, body) if resp.status_code == 429 else None
                raise ProviderError(
                    f"{self.name}: HTTP {resp.status_code}", provider=self.name,
                    status=resp.status_code, body=body,
                    code=safe_error_code(resp.status_code),
                    retry_after=retry_after,
                )
            data = resp.json()
            usage = data.get("usage") if isinstance(data, dict) else None
            if isinstance(usage, dict) and usage.get("prompt_tokens") is not None:
                logger.info(
                    "llm_usage provider=%s model=%s prompt_tokens=%s completion_tokens=%s",
                    self.name, self.model, usage.get("prompt_tokens"), usage.get("completion_tokens"),
                )
            else:
                logger.info(
                    "llm_usage provider=%s model=%s prompt_tokens_est=%d",
                    self.name, self.model, estimate_prompt_tokens(messages, tools),
                )
            message = data["choices"][0]["message"]
            if not isinstance(message, dict):
                raise ProviderError(
                    f"{self.name}: malformed response", provider=self.name,
                    status=resp.status_code, body=self._redact(resp.text or ""),
                    code="provider_error",
                )
            return message
        except ProviderError:
            raise
        except Exception as exc:
            raise ProviderError(
                f"{self.name}: {type(exc).__name__}", provider=self.name,
                status=None, body=self._redact(str(exc)), code="provider_unavailable",
            ) from exc


class ProviderChain:
    """Try providers in order. Retry malformed tool-call JSON once, then fall back."""

    def __init__(self, providers: list[Any]):
        self.providers = list(providers)
        self.stats = {
            "rate_limit_waits": 0,
            "rate_limit_wait_ms": 0,
            "rate_limit_retries": 0,
        }

    async def _attempt(self, provider, messages: list[dict], tools: list[dict] | None) -> dict:
        msg = await provider.chat(messages, tools)
        try:
            validate_message(msg)
            return msg
        except MalformedToolCall as exc:
            corrective = list(messages) + [
                {"role": "assistant", "content": str(msg.get("content") or "")},
                {
                    "role": "user",
                    "content": (
                        "Your previous tool call had invalid JSON arguments: "
                        f"{exc}. Retry once with valid JSON object arguments."
                    ),
                },
            ]
            msg2 = await provider.chat(corrective, tools)
            validate_message(msg2)
            return msg2

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        if not self.providers:
            raise ProviderUnavailable("no LLM provider configured")
        failures: list[ProviderError] = []
        last_error: Exception | None = None
        for provider in self.providers:
            pname = getattr(provider, "name", type(provider).__name__)
            try:
                try:
                    return await self._attempt(provider, messages, tools)
                except ProviderError as exc:
                    if exc.safe_code == "provider_rate_limited":
                        hint = exc.retry_after if exc.retry_after is not None else 1.0
                        wait = max(0.0, min(float(hint), config.LLM_RATE_LIMIT_MAX_WAIT))
                        logger.info(
                            "provider rate limited provider=%s status=%s retry_after=%s wait=%.2fs",
                            pname, exc.status, exc.retry_after, wait,
                        )
                        self.stats["rate_limit_waits"] += 1
                        self.stats["rate_limit_wait_ms"] += int(round(wait * 1000))
                        self.stats["rate_limit_retries"] += 1
                        await asyncio.sleep(wait)
                        return await self._attempt(provider, messages, tools)
                    raise
            except Exception as exc:  # provider down, rate-limited again, malformed twice
                if isinstance(exc, ProviderError):
                    err = exc
                    if not err.provider:
                        err.provider = pname
                else:
                    err = ProviderError(
                        f"{pname}: {type(exc).__name__}", provider=pname,
                        status=None, body=str(exc)[:300], code="provider_error",
                    )
                failures.append(err)
                last_error = err
                logger.warning(
                    "provider failure provider=%s status=%s code=%s body=%s",
                    err.provider or pname, err.status, err.safe_code, (err.body or "")[:300],
                )
                continue
        raise ProviderUnavailable("all LLM providers failed", failures=failures) from last_error


def build_default_llm() -> ProviderChain:
    factories: dict[str, Any] = {}
    if config.GEMINI_API_KEY:
        factories["gemini"] = lambda: OpenAICompatibleProvider(
            name="gemini", base_url=config.GEMINI_BASE_URL,
            api_key=config.GEMINI_API_KEY, model=config.GEMINI_MODEL,
        )
    if config.GROQ_API_KEY:
        factories["groq"] = lambda: OpenAICompatibleProvider(
            name="groq", base_url=config.GROQ_BASE_URL,
            api_key=config.GROQ_API_KEY, model=config.GROQ_MODEL,
        )
    if config.OPENROUTER_API_KEY:
        factories["openrouter"] = lambda: OpenAICompatibleProvider(
            name="openrouter", base_url=config.OPENROUTER_BASE_URL,
            api_key=config.OPENROUTER_API_KEY, model=config.OPENROUTER_MODEL,
            extra_headers={"HTTP-Referer": "https://twiggy-genie.local", "X-Title": "Twiggy Genie"},
        )
    order = config.LLM_PROVIDER_ORDER or ["gemini", "groq", "openrouter"]
    providers = [factories[name]() for name in order if name in factories]
    if not providers:
        providers = [factories[name]() for name in ("gemini", "groq", "openrouter") if name in factories]
    return ProviderChain(providers)
