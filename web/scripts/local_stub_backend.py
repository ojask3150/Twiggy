"""Local-only launcher for frontend E2E when the deployed backend or LLM keys are unavailable.

It runs the real FastAPI app and real MCP tools, but swaps the LLM for a deterministic
stand-in that drives the F2 happy path: search -> menu -> add -> preview. It does not
modify backend/ or agent/.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for path in (str(ROOT), str(ROOT / "backend")):
    if path not in sys.path:
        sys.path.insert(0, path)

os.environ["MCP_URL"] = "http://127.0.0.1:8000/mcp"
os.environ.setdefault("TWIGGY_DATA_DIR", str(ROOT / "data"))

from agent import api as agent_api  # noqa: E402
from agent.graph import Agent  # noqa: E402

DISH_RE = re.compile(r"\b(D\d{4})\b")
RESTAURANT_RE = re.compile(r"\b(R\d{3})\b")


def _last_user(messages: list[dict]) -> str:
    for message in reversed(messages):
        if message.get("role") == "user":
            return str(message.get("content") or "")
    return ""


def _tool_payload(messages: list[dict]) -> dict:
    for message in reversed(messages):
        if message.get("role") == "tool":
            try:
                value = json.loads(message.get("content") or "{}")
                return value if isinstance(value, dict) else {}
            except Exception:
                return {}
    return {}


def _has_tool(messages: list[dict]) -> bool:
    return any(message.get("role") == "tool" for message in messages)


class StubLLM:
    """Deterministic replies for the F2 happy path; tools remain real."""

    async def chat(self, messages, tools=None):
        system = messages[0]["content"] if messages else ""
        node_match = re.search(r"NODE:\s*(\w+)", system)
        node = node_match.group(1) if node_match else "router"
        user_text = _last_user(messages)
        lowered = user_text.lower()

        if node == "router":
            if any(word in lowered for word in ("menu", "show", "add", "order", "spicy", "veg")):
                return {"role": "assistant", "content": "order"}
            return {"role": "assistant", "content": "other"}

        if node == "search_agent":
            if "menu" in lowered:
                restaurant_match = RESTAURANT_RE.search(user_text)
                if not _has_tool(messages) and restaurant_match:
                    return {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": "call_stub_menu",
                                "type": "function",
                                "function": {
                                    "name": "get_menu",
                                    "arguments": json.dumps(
                                        {"restaurant_id": restaurant_match.group(1)}
                                    ),
                                },
                            }
                        ],
                    }
                payload = _tool_payload(messages)
                restaurant = payload.get("restaurant") or {}
                count = payload.get("count") or len(payload.get("dishes") or [])
                return {
                    "role": "assistant",
                    "content": (
                        f"Here are the safe options from {restaurant.get('name') or 'this kitchen'} "
                        f"({count} dishes). Anything that conflicts with your profile is marked Blocked."
                    ),
                }

            if not _has_tool(messages):
                return {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call_stub_search",
                            "type": "function",
                            "function": {
                                "name": "search_restaurants",
                                "arguments": json.dumps(
                                    {"veg": True, "max_price": 300, "limit": 4, "open_now": True}
                                ),
                            },
                        }
                    ],
                }
            payload = _tool_payload(messages)
            count = payload.get("total") or len(payload.get("restaurants") or [])
            return {
                "role": "assistant",
                "content": (
                    f"I found {count} restaurants that fit. Open a menu to see the full dish cards "
                    "with allergens and spice levels."
                ),
            }

        if node == "cart_agent":
            dish_match = DISH_RE.search(user_text)
            qty_match = re.search(r"\badd\s+(\d+)\s+of\b", lowered)
            qty = int(qty_match.group(1)) if qty_match else 1
            if not _has_tool(messages) and dish_match:
                return {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call_stub_add",
                            "type": "function",
                            "function": {
                                "name": "add_to_cart",
                                "arguments": json.dumps(
                                    {"dish_id": dish_match.group(1), "qty": qty}
                                ),
                            },
                        }
                    ],
                }
            payload = _tool_payload(messages)
            if isinstance(payload.get("error"), dict):
                error = payload["error"]
                return {
                    "role": "assistant",
                    "content": f"I couldn't add that: {error.get('message') or 'cart error'}",
                }
            return {"role": "assistant", "content": "Added to your cart."}

        if node == "clarifier":
            return {"role": "assistant", "content": "What are you in the mood for?"}

        return {
            "role": "assistant",
            "content": "Tell me what you feel like eating and I'll find a safe option for you.",
        }


def make_agent(token, checkpointer, event_sink=None):
    return Agent(
        StubLLM(),
        agent_api.make_mcp(token),
        checkpointer=checkpointer,
        event_sink=event_sink,
    )


agent_api.make_agent = make_agent

import uvicorn  # noqa: E402
from app.main import app  # noqa: E402

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="warning", access_log=False)
