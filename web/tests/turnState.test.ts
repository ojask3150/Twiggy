import { describe, expect, it } from "vitest";
import {
  applyToolCall,
  applyToolResult,
  blockedMessage,
  cartItemCount,
  extractConfirmation,
  mergeResults,
  resolveConfirmation,
  summarizeToolResult,
} from "../lib/turnState";
import type { Cart, ConfirmationRequestEvent, ToolResultEvent } from "../lib/types";

describe("tool trace pairing", () => {
  it("pairs tool_call and tool_result by call_id", () => {
    let trace = applyToolCall(undefined, {
      type: "tool_call",
      call_id: "call_1",
      tool: "search_restaurants",
      arguments: { veg: true, max_price: 300 },
    });
    expect(trace).toHaveLength(1);
    expect(trace[0].status).toBe("running");

    trace = applyToolResult(trace, {
      type: "tool_result",
      call_id: "call_1",
      tool: "search_restaurants",
      ok: true,
      latency_ms: 42,
      result: { total: 2, restaurants: [{ name: "Chaat Hub 1" }, { name: "Dosa Junction 7" }] },
      error: null,
    });

    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      callId: "call_1",
      status: "done",
      latencyMs: 42,
      arguments: { veg: true, max_price: 300 },
    });
    expect(summarizeToolResult(trace[0])).toContain("2 restaurants");
  });

  it("keeps an error result and ignores duplicate tool calls", () => {
    const call = {
      type: "tool_call" as const,
      call_id: "call_2",
      tool: "add_to_cart",
      arguments: { dish_id: "D0003", qty: 1 },
    };
    let trace = applyToolCall([], call);
    trace = applyToolCall(trace, call);
    expect(trace).toHaveLength(1);

    trace = applyToolResult(trace, {
      type: "tool_result",
      call_id: "call_2",
      tool: "add_to_cart",
      ok: false,
      latency_ms: 18,
      result: null,
      error: { code: "ALLERGEN_CONFLICT", message: "Rava Upma: contains tree_nut" },
    });
    expect(trace[0].status).toBe("error");
    expect(summarizeToolResult(trace[0])).toContain("ALLERGEN_CONFLICT");
  });
});

describe("tool result cards", () => {
  const searchEvent: ToolResultEvent = {
    type: "tool_result",
    call_id: "call_1",
    tool: "search_restaurants",
    ok: true,
    latency_ms: 30,
    result: {
      total: 1,
      restaurants: [
        {
          id: "R001",
          name: "Chaat Hub 1",
          city: "Bengaluru",
          cuisine: "South Indian",
          rating: 4.7,
          is_open: true,
          eta_minutes: 24,
          matching_dishes_count: 3,
          sample_matching_dishes: [
            {
              id: "D0001",
              name: "Mysore Masala Dosa",
              price: 343,
              spice_level: 4,
              veg_type: "veg",
              allergens: [],
            },
          ],
        },
      ],
    },
    error: null,
  };

  it("extracts restaurant cards and sample dishes from search_restaurants", () => {
    const results = mergeResults(undefined, searchEvent);
    expect(results?.restaurantsTotal).toBe(1);
    expect(results?.restaurants?.[0]).toMatchObject({
      id: "R001",
      name: "Chaat Hub 1",
      cuisine: "South Indian",
    });
    expect(results?.restaurants?.[0].sample_matching_dishes?.[0]).toMatchObject({
      id: "D0001",
      name: "Mysore Masala Dosa",
      price: 343,
    });
  });

  it("extracts menu cards and keeps blocked flags", () => {
    const results = mergeResults(undefined, {
      type: "tool_result",
      call_id: "call_2",
      tool: "get_menu",
      ok: true,
      latency_ms: 20,
      result: {
        restaurant: { id: "R001", name: "Chaat Hub 1", cuisine: "South Indian" },
        count: 2,
        dishes: [
          {
            id: "D0001",
            name: "Mysore Masala Dosa",
            price: 343,
            veg_type: "veg",
            spice_level: 4,
            allergens: [],
            prep_minutes: 10,
            blocked: false,
          },
          {
            id: "D0003",
            name: "Rava Upma",
            price: 343,
            veg_type: "veg",
            spice_level: 1,
            allergens: ["gluten", "tree_nut"],
            prep_minutes: 12,
            blocked: true,
            blocked_reason: "Rava Upma: contains tree_nut",
            blocked_code: "ALLERGEN_CONFLICT",
          },
        ],
      },
      error: null,
    });

    expect(results?.menu?.restaurant?.name).toBe("Chaat Hub 1");
    expect(results?.menu?.dishes).toHaveLength(2);
    expect(results?.menu?.dishes[1]).toMatchObject({ blocked: true, id: "D0003" });
    expect(blockedMessage(results!.menu!.dishes[1])).toBe("Blocked: contains tree_nut");
  });

  it("ignores failed tool results", () => {
    const results = mergeResults(
      { restaurants: [] },
      {
        type: "tool_result",
        call_id: "call_3",
        tool: "search_restaurants",
        ok: false,
        result: null,
        error: { code: "TOOL_ERROR", message: "boom" },
      },
    );
    expect(results?.restaurants).toEqual([]);
  });
});

describe("confirmation and cart helpers", () => {
  const event: ConfirmationRequestEvent = {
    type: "confirmation_request",
    confirmation_id: "cnf_1",
    restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru" },
    items: [{ dish_id: "D0001", name: "Mysore Masala Dosa", qty: 8, price: 343, line_total: 2744 }],
    total: 2744,
    eta_minutes: 24,
    delivery_address: "Bengaluru default address",
    requires_high_value_ack: true,
    over_budget: false,
    budget: null,
    question: "Total Rs 2744 is above Rs 2000. Please reply yes again.",
    stage: "high_value_ack",
  };

  it("extracts the second-confirmation prompt and resolves a card once", () => {
    const card = extractConfirmation(event, "card-1");
    expect(card.stage).toBe("high_value_ack");
    expect(card.requires_high_value_ack).toBe(true);
    expect(card.resolved).toBe(false);

    const resolved = resolveConfirmation(card, "You said yes");
    expect(resolved.resolved).toBe(true);
    expect(resolved.responseLabel).toBe("You said yes");
    expect(resolved.cardId).toBe("card-1");
  });

  it("infers the high-value ack stage when the backend omits stage", () => {
    const card = extractConfirmation(
      {
        ...event,
        stage: undefined,
        question: "Total Rs 2744 is above Rs 2000. Please reply yes again to confirm this high-value order.",
      },
      "card-2",
    );
    expect(card.stage).toBe("high_value_ack");
    expect(card.requires_high_value_ack).toBe(true);

    const overBudget = extractConfirmation(
      {
        ...event,
        stage: undefined,
        question: "This order total Rs 2744 exceeds your budget Rs 2000. Please reply yes to explicitly confirm.",
      },
      "card-3",
    );
    expect(overBudget.stage).toBe("over_budget_ack");
  });

  it("counts cart quantities", () => {
    const cart: Cart = {
      items: [
        { dish_id: "D0001", name: "A", qty: 2, price: 100, line_total: 200 },
        { dish_id: "D0002", name: "B", qty: 3, price: 50, line_total: 150 },
      ],
      total: 350,
    };
    expect(cartItemCount(cart)).toBe(5);
    expect(cartItemCount(null)).toBe(0);
  });

  it("formats blocked messages from codes when no reason exists", () => {
    expect(blockedMessage({ id: "D1", name: "X", price: 1, blocked_code: "DIET_CONFLICT" })).toBe(
      "Blocked: diet conflict",
    );
    expect(blockedMessage({ id: "D2", name: "Y", price: 1 })).toBe("Blocked for your profile");
  });
});
