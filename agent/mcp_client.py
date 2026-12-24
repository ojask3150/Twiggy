"""MCP client wrapper. Genie talks to the backend only through this client."""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Any, Protocol

from .config import MCP_RETRIES, MCP_TIMEOUT_SECONDS, MCP_URL


class ToolError(Exception):
    def __init__(self, code: str, message: str, hint: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "hint": self.hint}


class MCPClient(Protocol):
    async def list_tools(self) -> list[dict]: ...

    async def call_tool(self, name: str, arguments: dict | None = None) -> dict: ...


def _parse_json_object(text: str) -> dict | None:
    text = (text or "").strip()
    if not text:
        return None
    try:
        val = json.loads(text)
        return val if isinstance(val, dict) else None
    except Exception:
        pass
    # MCP SDK sometimes prefixes the JSON error with wrapper text.
    start = text.find("{")
    if start == -1:
        return None
    try:
        val, _ = json.JSONDecoder().raw_decode(text[start:])
        return val if isinstance(val, dict) else None
    except Exception:
        return None


def _error_from_payload(payload: dict | None, fallback: str) -> ToolError:
    if isinstance(payload, dict):
        err = payload.get("error") if isinstance(payload.get("error"), dict) else payload
        code = err.get("code") or "TOOL_ERROR"
        message = err.get("message") or fallback or "tool call failed"
        hint = err.get("hint")
        return ToolError(str(code), str(message), None if hint is None else str(hint))
    return ToolError("TOOL_ERROR", fallback or "tool call failed", None)


def _normalize_call_result(result: Any) -> dict:
    is_error = bool(getattr(result, "isError", False))
    structured = getattr(result, "structuredContent", None)
    texts = []
    for content in getattr(result, "content", None) or []:
        text = getattr(content, "text", None)
        if text:
            texts.append(text)
    raw_text = "\n".join(texts)
    parsed = structured if isinstance(structured, dict) else _parse_json_object(raw_text)
    if is_error or (isinstance(parsed, dict) and parsed.get("error")):
        raise _error_from_payload(parsed, raw_text)
    if isinstance(parsed, dict):
        return parsed
    if raw_text:
        return {"text": raw_text}
    return {}


def _tool_to_openai_schema(tool: Any) -> dict:
    name = getattr(tool, "name", None) or (tool.get("name") if isinstance(tool, dict) else "")
    desc = getattr(tool, "description", None) or (tool.get("description") if isinstance(tool, dict) else "")
    schema = getattr(tool, "inputSchema", None)
    if schema is None and isinstance(tool, dict):
        schema = tool.get("inputSchema") or tool.get("parameters")
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": desc or "",
            "parameters": schema or {"type": "object", "properties": {}},
        },
    }


class StreamableHTTPMCPClient:
    """Stateless Streamable HTTP MCP client using the user's bearer token."""

    def __init__(
        self,
        token: str,
        *,
        url: str = MCP_URL,
        timeout: float = MCP_TIMEOUT_SECONDS,
        retries: int = MCP_RETRIES,
    ):
        if not token:
            raise ValueError("bearer token is required")
        self.token = token
        self.url = url
        self.timeout = timeout
        self.retries = max(0, retries)
        self._tools_cache: list[dict] | None = None
        self._stack = None
        self._session_obj = None

    async def _ensure_session(self):
        if self._session_obj is not None:
            return self._session_obj
        from contextlib import AsyncExitStack

        from mcp import ClientSession
        from mcp.client.streamable_http import streamablehttp_client

        stack = AsyncExitStack()
        try:
            headers = {"Authorization": f"Bearer {self.token}"}
            read, write, _ = await stack.enter_async_context(
                streamablehttp_client(
                    self.url, headers=headers, timeout=self.timeout,
                    sse_read_timeout=self.timeout,
                )
            )
            session = await stack.enter_async_context(ClientSession(read, write))
            await session.initialize()
        except Exception:
            await stack.aclose()
            raise
        self._stack = stack
        self._session_obj = session
        return session

    async def aclose(self) -> None:
        stack, self._stack, self._session_obj = self._stack, None, None
        if stack is not None:
            try:
                await stack.aclose()
            except Exception:
                pass

    @asynccontextmanager
    async def _session(self):
        yield await self._ensure_session()

    async def _with_retry(self, fn):
        last_exc = None
        for attempt in range(self.retries + 1):
            try:
                return await fn()
            except ToolError:
                raise
            except Exception as exc:  # network/cold-start/session failure
                last_exc = exc
                if attempt < self.retries:
                    await self.aclose()
                    await asyncio.sleep(0.5 * (attempt + 1))
        raise last_exc

    async def list_tools(self) -> list[dict]:
        if self._tools_cache is not None:
            return self._tools_cache

        async def _do():
            async with self._session() as session:
                result = await session.list_tools()
            return [_tool_to_openai_schema(t) for t in (result.tools or [])]

        self._tools_cache = await self._with_retry(_do)
        return self._tools_cache

    async def call_tool(self, name: str, arguments: dict | None = None) -> dict:
        async def _do():
            # Keep normalization outside the anyio task group; raising inside
            # _session() wraps ToolError in an ExceptionGroup.
            async with self._session() as session:
                result = await session.call_tool(name, arguments or {})
            return _normalize_call_result(result)

        return await self._with_retry(_do)
