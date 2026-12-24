import { describe, expect, it } from "vitest";
import {
  deriveReplayFrames,
  nodeForLiveEvent,
  nodeForTool,
  progressForOrderStatus,
} from "../lib/graph";
import { buildQuickReplies } from "../lib/quickReplies";
import {
  isSafetyShieldCode,
  safetyEntryFromToolError,
  safetyShieldTitle,
} from "../lib/safety";
import { REPLAY_FIXTURES } from "../lib/replayFixtures";
import type { AgentEvent } from "../lib/types";

describe("safety shield helpers", () => {
  it("maps known guardrail codes and ignores unknown ones", () => {
    expect(isSafetyShieldCode("ALLERGEN_CONFLICT")).toBe(true);
    expect(isSafetyShieldCode("NOT_FOUND")).toBe(false);
    expect(isSafetyShieldCode(undefined)).toBe(false);
    expect(safetyShieldTitle("DIET_CONFLICT")).toBe("Diet shield");
    expect(safetyShieldTitle("SOMETHING_ELSE")).toBe("Safety shield");
  });

  it("builds a log entry only for shield codes", () => {
    const entry = safetyEntryFromToolError(
      "add_to_cart",
      { code: "ALLERGEN_CONFLICT", message: "Prawn Curry: contains shellfish" },
      123,
    );
    expect(entry).toMatchObject({
      code: "ALLERGEN_CONFLICT",
      title: "Allergen shield",
      detail: "Prawn Curry: contains shellfish",
      tool: "add_to_cart",
      at: 123,
    });
    expect(safetyEntryFromToolError("track_order", { code: "NOT_FOUND" })).toBeNull();
    expect(safetyEntryFromToolError("add_to_cart", null)).toBeNull();
  });
});

describe("state-aware quick replies", () => {
  it("prioritises confirmation, then active order, then delivered/cancelled, then cart, then defaults", () => {
    expect(
      buildQuickReplies({ pendingConfirmation: true, orderStatus: "PREPARING", cartCount: 2 })[0],
    ).toMatchObject({ message: "yes", tone: "primary" });

    expect(
      buildQuickReplies({ pendingConfirmation: false, orderStatus: "OUT_FOR_DELIVERY", cartCount: 0 })
        .map((item) => item.id),
    ).toEqual(["track", "where"]);

    expect(
      buildQuickReplies({ pendingConfirmation: false, orderStatus: "DELIVERED", cartCount: 0 })[0].id,
    ).toBe("again");
    expect(
      buildQuickReplies({ pendingConfirmation: false, orderStatus: "CANCELLED", cartCount: 0 })[0].id,
    ).toBe("else");

    expect(
      buildQuickReplies({ pendingConfirmation: false, orderStatus: null, cartCount: 1 })
        .map((item) => item.id),
    ).toEqual(["two", "dessert"]);
    expect(
      buildQuickReplies({ pendingConfirmation: false, orderStatus: null, cartCount: 0 }),
    ).toHaveLength(3);
  });
});

describe("graph replay and live mapping", () => {
  it("maps tools to their owning nodes", () => {
    expect(nodeForTool("search_restaurants")).toBe("search_agent");
    expect(nodeForTool("add_to_cart")).toBe("cart_agent");
    expect(nodeForTool("place_order")).toBe("order_node");
    expect(nodeForTool("view_cart")).toBe("router");
    expect(nodeForTool("view_cart", true)).toBe("verifier");
  });

  it("maps live events to graph nodes", () => {
    const confirmation = {
      type: "confirmation_request",
      seq: 1,
      ts: "2026-12-21T12:00:00Z",
    } as AgentEvent;
    const order = {
      type: "order_update",
      seq: 2,
      ts: "2026-12-21T12:00:00Z",
    } as AgentEvent;
    expect(nodeForLiveEvent(confirmation)).toBe("confirmation_node");
    expect(nodeForLiveEvent(order)).toBe("tracking_node");
    expect(
      nodeForLiveEvent(
        { type: "tool_call", tool: "place_order", seq: 3, ts: "t" } as unknown as AgentEvent,
        "confirmation_node",
      ),
    ).toBe("order_node");
  });

  it("replays every fixture deterministically without network calls", () => {
    const [normal, allergen, missing] = REPLAY_FIXTURES;

    const normalFrames = deriveReplayFrames(normal);
    const normalNodes = new Set(normalFrames.map((frame) => frame.node));
    for (const node of [
      "router",
      "search_agent",
      "cart_agent",
      "verifier",
      "preview_node",
      "confirmation_node",
      "order_node",
      "tracking_node",
    ] as const) {
      expect(normalNodes.has(node)).toBe(true);
    }
    expect(deriveReplayFrames(normal)).toEqual(normalFrames);

    const allergenFrames = deriveReplayFrames(allergen);
    expect(allergenFrames.some((frame) => frame.errorCode === "ALLERGEN_CONFLICT")).toBe(true);

    const missingFrames = deriveReplayFrames(missing);
    expect(missingFrames.length).toBeGreaterThan(10);
    expect(missingFrames.some((frame) => frame.node === "search_agent")).toBe(true);
  });

  it("advances route progress with order status", () => {
    const progress = (["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const).map(
      (status) => progressForOrderStatus(status),
    );
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progressForOrderStatus("CANCELLED")).toBeGreaterThan(0);
    expect(progressForOrderStatus("CANCELLED")).toBeLessThan(1);
    expect(progressForOrderStatus(null)).toBe(0);
  });
});
