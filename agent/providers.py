"""OpenAI-compatible LLM providers with fallback and malformed-JSON retry."""
from __future__ import annotations

import json
from typing import Any

import httpx

from . import config


class MalformedToolCall(Exception):
    pass


class ProviderError(Exception):
    pass


class ProviderUnavailable(ProviderError):
    pass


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

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        if not self.api_key:
            raise ProviderError(f"{self.name}: API key missing")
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
                raise ProviderError(f"{self.name}: HTTP {resp.status_code}")
            data = resp.json()
            message = data["choices"][0]["message"]
            if not isinstance(message, dict):
                raise ProviderError(f"{self.name}: malformed response")
            return message
        except ProviderError:
            raise
        except Exception as exc:
            raise ProviderError(f"{self.name}: {type(exc).__name__}") from exc


class ProviderChain:
    """Try providers in order. Retry malformed tool-call JSON once, then fall back."""

    def __init__(self, providers: list[Any]):
        self.providers = list(providers)

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        if not self.providers:
            raise ProviderUnavailable("no LLM provider configured")
        last_error: Exception | None = None
        for provider in self.providers:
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
                last_error = exc
                continue
        raise ProviderUnavailable("all LLM providers failed") from last_error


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
