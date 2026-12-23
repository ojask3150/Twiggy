"""OpenAI-compatible LLM providers with fallback and malformed-JSON retry."""
from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from . import config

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
                 status: int | None = None, body: str = "", code: str = "provider_error"):
        super().__init__(message)
        self.provider = provider
        self.status = status
        self.body = body
        self.code = code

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
    ):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.extra_headers = extra_headers or {}

    def _redact(self, text: str) -> str:
        text = text or ""
        if self.api_key:
            text = text.replace(self.api_key, "***")
        return " ".join(text.split())[:300]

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
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                resp = await client.post(
                    f"{self.base_url}/chat/completions", headers=headers, json=payload
                )
            if resp.status_code >= 400:
                body = self._redact(resp.text or "")
                raise ProviderError(
                    f"{self.name}: HTTP {resp.status_code}", provider=self.name,
                    status=resp.status_code, body=body,
                    code=safe_error_code(resp.status_code),
                )
            data = resp.json()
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

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        if not self.providers:
            raise ProviderUnavailable("no LLM provider configured")
        failures: list[ProviderError] = []
        last_error: Exception | None = None
        for provider in self.providers:
            pname = getattr(provider, "name", type(provider).__name__)
            try:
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
            except Exception as exc:  # provider down, rate-limited, malformed twice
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
    providers: list[OpenAICompatibleProvider] = []
    if config.GEMINI_API_KEY:
        providers.append(OpenAICompatibleProvider(
            name="gemini", base_url=config.GEMINI_BASE_URL,
            api_key=config.GEMINI_API_KEY, model=config.GEMINI_MODEL,
        ))
    if config.GROQ_API_KEY:
        providers.append(OpenAICompatibleProvider(
            name="groq", base_url=config.GROQ_BASE_URL,
            api_key=config.GROQ_API_KEY, model=config.GROQ_MODEL,
        ))
    if config.OPENROUTER_API_KEY:
        providers.append(OpenAICompatibleProvider(
            name="openrouter", base_url=config.OPENROUTER_BASE_URL,
            api_key=config.OPENROUTER_API_KEY, model=config.OPENROUTER_MODEL,
            extra_headers={"HTTP-Referer": "https://twiggy-genie.local", "X-Title": "Twiggy Genie"},
        ))
    return ProviderChain(providers)
