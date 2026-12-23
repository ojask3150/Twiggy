# SSE event contract (draft for the agent service / Phase 6)

Transport: `POST /api/agent/chat` with JSON `{"message": "...", "session_id": "..."}` (Bearer token required), `text/event-stream`. Reconnect/replay uses `GET /api/agent/stream?session_id=...&last_event_id=...` (or `Last-Event-ID` header). Session restore is `GET /api/agent/sessions/{session_id}`; reset is `DELETE /api/agent/sessions/{session_id}`.
Each event: `event: <name>\ndata: <one-line JSON>\n\n`.
Every `data` JSON includes `type` (same as event name), `seq` (monotonic int per session), `ts` (ISO-8601 UTC).
The agent service emits these; the frontend session should handle unknown event names by ignoring them.

## 1. `token`
Streamed assistant text delta.
```json
{"type":"token","seq":1,"ts":"2026-12-21T12:00:01Z","message_id":"msg_1","delta":"Here are "}
```
Final message uses `"delta": ""` with `"done": true` or a separate `message_end` (optional).
```json
{"type":"token","seq":2,"ts":"2026-12-21T12:00:02Z","message_id":"msg_1","delta":"","done":true}
```

## 2. `tool_call`
Agent invoked an MCP tool (emitted before execution).
```json
{"type":"tool_call","seq":3,"ts":"2026-12-21T12:00:03Z","call_id":"call_1","tool":"search_restaurants",
 "arguments":{"cuisine":"South Indian","veg":true,"max_price":300,"max_eta":30},"status":"running"}
```

## 3. `tool_result`
Tool returned (success or structured error). `latency_ms` for trace display. `result` is the tool output or `{"error":{...}}`.
```json
{"type":"tool_result","seq":4,"ts":"2026-12-21T12:00:03Z","call_id":"call_1","tool":"search_restaurants",
 "ok":true,"latency_ms":42,"result":{"total":3,"restaurants":[{"id":"R001","name":"Chaat Hub 1","eta_minutes":21}]},
 "error":null}
```
Error example:
```json
{"type":"tool_result","seq":5,"ts":"2026-12-21T12:00:04Z","call_id":"call_2","tool":"add_to_cart",
 "ok":false,"latency_ms":18,"result":null,
 "error":{"code":"ALLERGEN_CONFLICT","message":"Rava Upma: contains tree_nut","hint":"Choose a dish marked not blocked in get_menu"}}
```

## 4. `cart_update`
Authoritative cart snapshot after any mutation or each turn (from `view_cart`). Frontend replaces its cart panel with this.
```json
{"type":"cart_update","seq":6,"ts":"2026-12-21T12:00:05Z",
 "cart":{"items":[{"dish_id":"D0001","name":"Mysore Masala Dosa","qty":2,"price":343,"line_total":686,
   "veg_type":"veg","spice_level":4,"allergens":[]}],
  "total":686,"restaurant":{"id":"R001","name":"Chaat Hub 1","city":"Bengaluru","cuisine":"South Indian","is_open":true},
  "violations":[],"empty":false,"over_budget":false,"budget":null,"address":"Bengaluru default address"}}
```

## 5. `confirmation_request`
Agent called `preview_order`; UI should show a confirm/cancel prompt. `place_order` is not offered to the LLM until the user replies affirmatively.
```json
{"type":"confirmation_request","seq":7,"ts":"2026-12-21T12:00:06Z",
 "confirmation_id":"cnf_abc123","expires_at":"2026-12-21T12:10:06Z",
 "restaurant":{"id":"R001","name":"Chaat Hub 1","city":"Bengaluru"},
 "items":[{"dish_id":"D0001","name":"Mysore Masala Dosa","qty":2,"price":343,"line_total":686}],
 "total":686,"eta_minutes":21,"delivery_address":"Bengaluru default address",
 "requires_high_value_ack":false,"over_budget":false,"budget":null,
 "question":"Place this order?"}
```

## 6. `order_update`
Live order status pushed into chat after placement (and on SSE reconnect / polling fallback). Emitted on status change.
```json
{"type":"order_update","seq":8,"ts":"2026-12-21T12:01:10Z",
 "order_id":"ord_xyz","status":"PREPARING","previous_status":"ACCEPTED",
 "eta_minutes":21,"eta_remaining_minutes":14,
 "timeline":[{"status":"PLACED","at":"2026-12-21T12:00:08Z"},
             {"status":"ACCEPTED","at":"2026-12-21T12:01:08Z"},
             {"status":"PREPARING","at":"2026-12-21T12:01:10Z"}],
 "items":[{"dish_id":"D0001","name":"Mysore Masala Dosa","qty":2}],
 "total":686,"cancellable":true}
```
`status` ∈ `PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED`. `cancellable` is true only in PLACED/ACCEPTED.

## Ordering & reconnect rules
- `seq` is strictly increasing within a session; clients can de-duplicate on `(session_id, seq)`.
- `cart_update` is always sent after `tool_result` for cart-mutating tools, and once at session start.
- On reconnect, client sends `Last-Event-ID`; server replays missed events or sends a fresh `cart_update` + last `order_update` per active order.
- Tool execution is server-side keyed by `call_id`; reconnecting must not re-run a tool call.
- Errors not tied to a tool are sent as `event: error` with `{"type":"error","seq":...,"code":"...","message":"...","hint":"..."}`.
