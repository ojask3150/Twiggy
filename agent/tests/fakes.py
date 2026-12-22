"""Deterministic test doubles for agent tests (no network)."""
from __future__ import annotations

import json
import re
from copy import deepcopy

TOOL_NAMES = [
    "search_restaurants", "get_menu", "add_to_cart", "view_cart",
    "preview_order", "place_order", "track_order", "cancel_order",
]

DEFAULT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": name,
            "description": f"{name} MCP tool",
            "parameters": {"type": "object", "properties": {}},
        },
    }
    for name in TOOL_NAMES
]

EMPTY_CART = {
    "items": [], "total": 0, "restaurant": None, "violations": [],
    "empty": True, "over_budget": False, "budget": None,
    "address": "Bengaluru default address",
}


def tool_call(name: str, args: dict | None = None, *, call_id: str = "call_1",
              raw_args: str | None = None) -> dict:
    arguments = raw_args if raw_args is not None else json.dumps(args or {})
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": arguments},
        }],
    }


def final(text: str) -> dict:
    return {"role": "assistant", "content": text}


class ScriptedLLM:
    def __init__(self, script: list):
        self.script = list(script)
        self.calls: list[dict] = []

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        self.calls.append({
            "messages": deepcopy(messages),
            "tools": deepcopy(tools or []),
        })
        if not self.script:
            raise AssertionError("ScriptedLLM ran out of responses")
        item = self.script.pop(0)
        if callable(item):
            item = item(messages, tools)
        if isinstance(item, Exception):
            raise item
        if isinstance(item, str):
            return {"role": "assistant", "content": item}
        return deepcopy(item)


class NodeScriptedLLM:
    """Scripted LLM keyed by the node marker in the system prompt (NODE: <name>)."""

    def __init__(self, scripts: dict[str, list]):
        self.scripts = {k: list(v) for k, v in scripts.items()}
        self.calls: list[dict] = []

    async def chat(self, messages: list[dict], tools: list[dict] | None = None) -> dict:
        self.calls.append({
            "messages": deepcopy(messages),
            "tools": deepcopy(tools or []),
        })
        system = messages[0]["content"] if messages else ""
        m = re.search(r"NODE:\s*(\w+)", system)
        node = m.group(1) if m else "router"
        queue = self.scripts.get(node)
        if not queue:
            raise AssertionError(f"NodeScriptedLLM ran out of responses for node {node}")
        item = queue.pop(0)
        if callable(item):
            item = item(messages, tools)
        if isinstance(item, Exception):
            raise item
        if isinstance(item, str):
            return {"role": "assistant", "content": item}
        return deepcopy(item)


class FakeMCP:
    def __init__(self, handlers: dict | None = None, tools: list[dict] | None = None,
                 cart: dict | None = None):
        self.handlers = dict(handlers or {})
        self.tools = tools if tools is not None else deepcopy(DEFAULT_TOOLS)
        self.calls: list[tuple[str, dict]] = []
        self.cart = deepcopy(cart) if cart is not None else deepcopy(EMPTY_CART)
        self.handlers.setdefault("view_cart", lambda args: deepcopy(self.cart))

    async def list_tools(self) -> list[dict]:
        return deepcopy(self.tools)

    async def call_tool(self, name: str, arguments: dict | None = None) -> dict:
        args = dict(arguments or {})
        self.calls.append((name, args))
        handler = self.handlers.get(name)
        if handler is None:
            return {}
        result = handler(args) if callable(handler) else handler.pop(0)
        if isinstance(result, Exception):
            raise result
        return result
