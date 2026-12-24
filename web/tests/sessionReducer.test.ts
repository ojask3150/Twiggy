import { describe, expect, it } from "vitest";
import {
  createSessionState,
  isActiveOrderStatus,
  normalizeCart,
  sessionReducer,
  type SessionAction,
  type SessionState,
} from "../lib/sessionReducer";
import type { OrderUpdateEvent, SessionSnapshot } from "../lib/types";

function emptyState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    messages: [],
    cart: null,
    orders: [],
    lastSeq: 0,
    seenSeqs: [],
    ...overrides,
  };
}

function reduce(state: SessionState, action: SessionAction): SessionState {
  return sessionReducer(state, action);
}

function orderEvent(
  overrides: Partial<OrderUpdateEvent> & Pick<OrderUpdateEvent, "seq" | "status">,
): OrderUpdateEvent {
  return {
    type: "order_update",
    order_id: "ord_1",
    eta_minutes: 30,
    eta_remaining_minutes: 20,
    timeline: [],
    items: [{ dish_id: "D0001", name: "Mysore Masala Dosa", qty: 1 }],
    total: 343,
    cancellable: overrides.status === "PLACED" || overrides.status === "ACCEPTED",
    ts: "2026-12-21T12:01:00Z",
    ...overrides,
  };
}

describe("order_update timeline reducer", () => {
  it("builds the PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED timeline, ETA and cancellable state", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "yes",
      userId: "u1",
      assistantId: "a1",
    });

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 1,
        status: "PLACED",
        eta_remaining_minutes: 30,
        cancellable: true,
        timeline: [{ status: "PLACED", at: "2026-12-21T12:00:08Z" }],
      }),
    });
    expect(state.orders[0]).toMatchObject({
      order_id: "ord_1",
      status: "PLACED",
      cancellable: true,
      eta_remaining_minutes: 30,
    });
    expect(state.messages[1].order?.timeline.map((entry) => entry.status)).toEqual(["PLACED"]);

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 2,
        status: "PREPARING",
        previous_status: "ACCEPTED",
        eta_remaining_minutes: 14,
        cancellable: false,
        timeline: [
          { status: "PLACED", at: "2026-12-21T12:00:08Z" },
          { status: "ACCEPTED", at: "2026-12-21T12:01:08Z" },
          { status: "PREPARING", at: "2026-12-21T12:01:10Z" },
        ],
      }),
    });
    expect(state.orders[0].status).toBe("PREPARING");
    expect(state.orders[0].cancellable).toBe(false);
    expect(state.orders[0].eta_remaining_minutes).toBe(14);
    expect(state.orders[0].timeline.map((entry) => entry.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
    ]);
    expect(isActiveOrderStatus(state.orders[0].status)).toBe(true);

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 3,
        status: "OUT_FOR_DELIVERY",
        previous_status: "PREPARING",
        eta_remaining_minutes: 6,
        timeline: [
          { status: "PLACED", at: "2026-12-21T12:00:08Z" },
          { status: "ACCEPTED", at: "2026-12-21T12:01:08Z" },
          { status: "PREPARING", at: "2026-12-21T12:01:10Z" },
          { status: "OUT_FOR_DELIVERY", at: "2026-12-21T12:10:00Z" },
        ],
      }),
    });
    expect(state.orders[0].status).toBe("OUT_FOR_DELIVERY");

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 4,
        status: "DELIVERED",
        previous_status: "OUT_FOR_DELIVERY",
        eta_remaining_minutes: 0,
        cancellable: false,
        timeline: [
          { status: "PLACED", at: "2026-12-21T12:00:08Z" },
          { status: "ACCEPTED", at: "2026-12-21T12:01:08Z" },
          { status: "PREPARING", at: "2026-12-21T12:01:10Z" },
          { status: "OUT_FOR_DELIVERY", at: "2026-12-21T12:10:00Z" },
          { status: "DELIVERED", at: "2026-12-21T12:22:00Z" },
        ],
      }),
    });
    expect(state.orders[0].status).toBe("DELIVERED");
    expect(state.orders[0].timeline.map((entry) => entry.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(state.orders[0].cancellable).toBe(false);
    expect(isActiveOrderStatus(state.orders[0].status)).toBe(false);
    // Only one tracker card on the assistant message.
    expect(state.messages[1].order?.status).toBe("DELIVERED");
  });

  it("merges a CANCELLED update without losing the steps already reached", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "yes",
      userId: "u1",
      assistantId: "a1",
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 1,
        status: "ACCEPTED",
        timeline: [
          { status: "PLACED", at: "2026-12-21T12:00:08Z" },
          { status: "ACCEPTED", at: "2026-12-21T12:01:08Z" },
        ],
      }),
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: orderEvent({
        seq: 2,
        status: "CANCELLED",
        cancellable: false,
        eta_remaining_minutes: 0,
        // Backend cancelled timeline only contains CANCELLED.
        timeline: [{ status: "CANCELLED", at: "2026-12-21T12:02:00Z" }],
      }),
    });
    expect(state.orders[0].status).toBe("CANCELLED");
    expect(state.orders[0].cancellable).toBe(false);
    expect(state.orders[0].timeline.map((entry) => entry.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "CANCELLED",
    ]);
  });
});

describe("reconnect seq dedupe in reducer", () => {
  it("ignores replayed seqs and applies only the missed tail once", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "dosa please",
      userId: "u1",
      assistantId: "a1",
    });

    const token1 = { type: "token", seq: 1, message_id: "m1", delta: "Here " } as const;
    state = reduce(state, { type: "event", assistantId: "a1", event: token1 });
    // Same event replayed on reconnect.
    state = reduce(state, { type: "event", assistantId: "a1", event: token1 });
    expect(state.messages[1].content).toBe("Here ");

    const toolCall = {
      type: "tool_call",
      seq: 2,
      call_id: "call_1",
      tool: "search_restaurants",
      arguments: { veg: true },
    } as const;
    state = reduce(state, { type: "event", assistantId: "a1", event: toolCall });
    state = reduce(state, { type: "event", assistantId: "a1", event: toolCall });
    expect(state.messages[1].trace).toHaveLength(1);

    const cart1 = {
      type: "cart_update",
      seq: 3,
      cart: {
        items: [{ dish_id: "D1", name: "Dosa", qty: 1, price: 100, line_total: 100 }],
        total: 100,
      },
    } as const;
    state = reduce(state, { type: "event", assistantId: "a1", event: cart1 });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: { ...cart1, cart: { ...cart1.cart, total: 999 } },
    });
    expect(state.cart?.total).toBe(100);

    const token2 = { type: "token", seq: 4, message_id: "m1", delta: "is a plan." } as const;
    state = reduce(state, { type: "event", assistantId: "a1", event: token2 });
    expect(state.messages[1].content).toBe("Here is a plan.");
    expect(state.lastSeq).toBe(4);
    expect(state.seenSeqs).toEqual([1, 2, 3, 4]);
  });
});

describe("cart clearing after an order is placed", () => {
  it("clears the cart on successful place_order and keeps the empty cart_update authoritative", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "yes",
      userId: "u1",
      assistantId: "a1",
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "cart_update",
        seq: 1,
        cart: {
          items: [{ dish_id: "D1", name: "Dosa", qty: 2, price: 343, line_total: 686 }],
          total: 686,
          restaurant: { id: "R1", name: "Chaat Hub 1", is_open: true },
        },
      },
    });
    expect(state.cart?.items).toHaveLength(1);

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "tool_result",
        seq: 2,
        call_id: "call_place_1",
        tool: "place_order",
        ok: true,
        latency_ms: 30,
        result: { order_id: "ord_1", status: "PLACED" },
        error: null,
      },
    });
    expect(state.cart?.items).toEqual([]);
    expect(state.cart?.total).toBe(0);

    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "cart_update",
        seq: 3,
        cart: {
          items: [],
          total: 0,
          restaurant: null,
          violations: [],
          empty: true,
          over_budget: false,
          budget: null,
        },
      },
    });
    expect(state.cart?.items).toEqual([]);
    expect(state.cart?.total).toBe(0);
    expect(state.cart?.empty).toBe(true);
  });

  it("does not clear the cart when place_order fails", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "yes",
      userId: "u1",
      assistantId: "a1",
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "cart_update",
        seq: 1,
        cart: {
          items: [{ dish_id: "D1", name: "Dosa", qty: 1, price: 100, line_total: 100 }],
          total: 100,
        },
      },
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "tool_result",
        seq: 2,
        call_id: "call_place_1",
        tool: "place_order",
        ok: false,
        latency_ms: 20,
        result: null,
        error: { code: "CART_CHANGED", message: "Cart changed" },
      },
    });
    expect(state.cart?.items).toHaveLength(1);
    expect(state.cart?.total).toBe(100);
  });

  it("normalizes a snapshot cart payload", () => {
    expect(normalizeCart({})?.empty).toBe(true);
    expect(normalizeCart(null)).toBeNull();
    expect(
      normalizeCart({
        items: [{ dish_id: "D1", name: "Dosa", qty: 1, price: 50, line_total: 50 }],
        total: 50,
      })?.total,
    ).toBe(50);
  });
});

describe("friendly SSE error handling", () => {
  it("maps safe codes to friendly copy and never shows the raw provider message", () => {
    let state = reduce(emptyState(), {
      type: "startTurn",
      userText: "order dosa",
      userId: "u1",
      assistantId: "a1",
    });
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "error",
        seq: 1,
        code: "provider_rate_limited",
        message: "gemini: HTTP 429 rate limited raw provider body",
        hint: "Retry shortly",
      },
    });
    const assistant = state.messages[1];
    expect(assistant.status).toBe("error");
    expect(assistant.errorCode).toBe("provider_rate_limited");
    expect(assistant.error).toMatch(/thinking queue is full/i);
    expect(assistant.error).not.toMatch(/gemini|429|provider body/i);
    expect(assistant.error).not.toMatch(/HTTP/);

    // A fallback provider-failure token must not leak raw text either.
    state = reduce(state, {
      type: "event",
      assistantId: "a1",
      event: {
        type: "token",
        seq: 2,
        delta: "Sorry, I'm having trouble reaching the assistant service right now.",
      },
    });
    state = reduce(state, { type: "finalize", assistantId: "a1", providerErrorCode: "provider_rate_limited" });
    expect(state.messages[1].content).toBe("");
    expect(state.messages[1].error).toMatch(/thinking queue is full/i);
  });
});

describe("session restore state", () => {
  it("restores history, pending confirmation and the last order with a Track fallback", () => {
    const snapshot: SessionSnapshot = {
      session_id: "s1",
      cart: {
        items: [{ dish_id: "D1", name: "Dosa", qty: 1, price: 343, line_total: 343 }],
        total: 343,
      },
      pending_preview: {
        confirmation_id: "cnf_1",
        restaurant: { id: "R1", name: "Chaat Hub 1", city: "Bengaluru" },
        items: [{ dish_id: "D1", name: "Dosa", qty: 1, price: 343, line_total: 343 }],
        total: 343,
        eta_minutes: 24,
        delivery_address: "Bengaluru default address",
        question: "Place this order?",
      },
      history: [
        { turn: 0, role: "user", content: "dosa please" },
        { turn: 0, role: "assistant", content: "Here is a preview." },
      ],
      last_order_id: "ord_old",
      last_event_seq: 4,
    };

    const state = createSessionState(snapshot);
    expect(state.cart?.items).toHaveLength(1);
    expect(state.lastSeq).toBe(4);
    expect(state.messages).toHaveLength(3);
    expect(state.messages[0]).toMatchObject({ role: "user", content: "dosa please" });
    expect(state.messages[1].confirmation).toMatchObject({
      confirmation_id: "cnf_1",
      resolved: false,
    });
    const orderMessage = state.messages.find((message) => message.order?.order_id === "ord_old");
    expect(orderMessage?.order).toMatchObject({ needsTrack: true, status: null });
    expect(state.orders).toHaveLength(1);

    // Replayed order_update fills the placeholder and removes the Track fallback.
    const next = reduce(state, {
      type: "event",
      assistantId: null,
      mode: "order-only",
      event: orderEvent({
        seq: 3,
        order_id: "ord_old",
        status: "ACCEPTED",
        timeline: [
          { status: "PLACED", at: "2026-12-21T12:00:08Z" },
          { status: "ACCEPTED", at: "2026-12-21T12:01:08Z" },
        ],
      }),
    });
    expect(next.orders[0]).toMatchObject({ status: "ACCEPTED", needsTrack: false });
    expect(next.messages.filter((message) => message.order?.order_id === "ord_old")).toHaveLength(1);
    expect(next.messages.find((message) => message.order?.order_id === "ord_old")?.order?.status).toBe(
      "ACCEPTED",
    );
  });
});
