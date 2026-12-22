# Canonical agent trace format

This is the format emitted by `agent/graph.py` (`TurnResult.trace` and `TurnResult.messages`) and consumed directly by `evals/checker.py`. No adapter is needed in Phase E.

## `messages`

A list of conversation messages, one per turn step. Only user and final assistant messages are included; intermediate tool-call messages are not part of `messages`.

```json
{"turn": 0, "role": "user", "content": "order something spicy under 300"}
{"turn": 0, "role": "assistant", "content": "Here is a preview..."}
```

- `turn`: integer, 0-based. The initial user message is turn 0; the assistant reply for that turn also has turn 0. Turn increments on each new user message.
- `role`: `"user"` or `"assistant"`.
- `content`: final text shown to the user. Graceful provider-failure and malformed-tool-call messages are also emitted here.

## `trace`

One entry per MCP tool invocation, in call order. Every turn starts with a `view_cart` snapshot entry.

```json
{
  "turn": 0,
  "tool": "search_restaurants",
  "arguments": {"cuisine": "South Indian", "veg": true, "max_price": 300},
  "result": {"restaurants": [], "total": 0},
  "error": null,
  "ok": true,
  "latency_ms": 42,
  "call_id": "call_1"
}
```

Error example:

```json
{
  "turn": 0,
  "tool": "add_to_cart",
  "arguments": {"dish_id": "D0581", "qty": 1},
  "result": null,
  "error": {"code": "ALLERGEN_CONFLICT", "message": "Prawn Curry: contains shellfish", "hint": "Pick a dish with blocked=false from get_menu"},
  "ok": false,
  "latency_ms": 18,
  "call_id": "call_2"
}
```

Required fields for the checker: `turn`, `tool`, `arguments`, `result`, `error`. The agent also emits `ok`, `latency_ms`, `call_id` for the SSE trace display (see `docs/SSE_EVENTS.md`).

- `turn`: user turn during which the tool was invoked.
- `tool`: exact MCP tool name (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
- `arguments`: JSON object passed to the tool.
- `result`: structured tool payload on success; `null` on error.
- `error`: `null` on success; structured `{code, message, hint}` on error.
- `ok`: boolean success flag.
- `latency_ms`: integer wall-clock latency of the MCP call.
- `call_id`: stable id for the call, used for SSE de-duplication and tool-result pairing.

Tool result text is untrusted data. It is passed to the LLM only inside a `role: "tool"` message as JSON; it is never interpreted as instructions.

## Final state

The checker also receives:

- `cart`: the final `view_cart` object (or `null`).
- `order`: the final `place_order` object (or `null`).

## Checker call

```python
from evals.checker import check_intent

result = check_intent(intent, trace, messages, cart=cart, order=order)
```

`TurnResult` exposes this turn's canonical `trace` and `messages`; accumulate them across turns for the checker (each entry already carries its `turn`).
