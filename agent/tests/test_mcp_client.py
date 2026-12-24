from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from agent.mcp_client import StreamableHTTPMCPClient, ToolError


class _FakeSessionCM:
    """Mimics a task group wrapping exceptions raised inside the session block."""

    async def __aenter__(self):
        class _Session:
            async def call_tool(self, name, args):
                text = (
                    'Error executing tool get_menu: '
                    '{"error": {"code": "NOT_FOUND", "message": "Restaurant R999 not found", "hint": ""}}'
                )
                return SimpleNamespace(
                    isError=True, structuredContent=None,
                    content=[SimpleNamespace(text=text)],
                )

        return _Session()

    async def __aexit__(self, exc_type, exc, tb):
        if exc is not None:
            raise ExceptionGroup("unhandled errors in a TaskGroup", [exc])
        return False


def test_tool_error_is_not_wrapped_in_exception_group(monkeypatch):
    client = StreamableHTTPMCPClient("token", url="http://example.invalid/mcp")
    monkeypatch.setattr(client, "_session", lambda: _FakeSessionCM())
    with pytest.raises(ToolError) as excinfo:
        asyncio.run(client.call_tool("get_menu", {"restaurant_id": "R999"}))
    assert excinfo.value.code == "NOT_FOUND"
    assert "R999" in excinfo.value.message


def test_session_is_reused_across_calls(monkeypatch):
    client = StreamableHTTPMCPClient("token", url="http://example.invalid/mcp")
    opens = {"n": 0, "calls": 0}

    class _Session:
        async def call_tool(self, name, args):
            opens["calls"] += 1
            return SimpleNamespace(isError=False, structuredContent={"ok": True}, content=[])

    client._session_obj = _Session()
    async def run():
        a = await client.call_tool("view_cart", {})
        b = await client.call_tool("view_cart", {})
        return a, b
    a, b = asyncio.run(run())
    assert a == b == {"ok": True}
    assert opens["n"] == 0 and opens["calls"] == 2
