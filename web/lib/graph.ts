import type { AgentEvent, Cart, OrderStatus } from "./types";
import { normalizeCart } from "./sessionReducer";

export type GraphNodeId =
  | "router"
  | "clarifier"
  | "search_agent"
  | "cart_agent"
  | "verifier"
  | "preview_node"
  | "confirmation_node"
  | "order_node"
  | "tracking_node";

export interface GraphNodeMeta {
  id: GraphNodeId;
  label: string;
  short: string;
  description: string;
  tools: string[];
  x: number;
  y: number;
}

export const GENIE_NODES: ReadonlyArray<GraphNodeMeta> = [
  {
    id: "router",
    label: "Router",
    short: "Router",
    description:
      "First stop every turn. Takes a view_cart snapshot and regex-routes simple asks (track, edit, confirm) before asking the LLM only when needed.",
    tools: ["view_cart"],
    x: 500,
    y: 82,
  },
  {
    id: "clarifier",
    label: "Clarifier",
    short: "Clarifier",
    description:
      "Asks at most one clarifying question when a request is too vague. No tools — it cannot mutate the cart or order.",
    tools: [],
    x: 120,
    y: 270,
  },
  {
    id: "search_agent",
    label: "Search agent",
    short: "Search",
    description:
      "Finds restaurants and dishes that fit the profile and filters. Read-only tools; blocked dishes never leave the server as safe options.",
    tools: ["search_restaurants", "get_menu"],
    x: 360,
    y: 270,
  },
  {
    id: "cart_agent",
    label: "Cart agent",
    short: "Cart",
    description:
      "Adds dishes and edits quantities through validated MCP tools. Cart mutations flow to the verifier before a preview is built.",
    tools: ["add_to_cart", "view_cart", "get_menu"],
    x: 600,
    y: 270,
  },
  {
    id: "verifier",
    label: "Verifier",
    short: "Verifier",
    description:
      "Deterministic safety check: re-reads the cart with view_cart and stops on diet/allergen conflicts, unavailable dishes, closed restaurants or over-budget totals.",
    tools: ["view_cart"],
    x: 840,
    y: 270,
  },
  {
    id: "preview_node",
    label: "Preview",
    short: "Preview",
    description:
      "Calls preview_order to build a 10-minute confirmation id, total, ETA and delivery address snapshot.",
    tools: ["preview_order"],
    x: 840,
    y: 510,
  },
  {
    id: "confirmation_node",
    label: "Confirmation gate",
    short: "Confirm",
    description:
      "Code-level LangGraph interrupt. No tools here: it waits for an explicit user yes, handles high-value / over-budget acks, and only then routes to the order node.",
    tools: [],
    x: 600,
    y: 510,
  },
  {
    id: "order_node",
    label: "Order",
    short: "Order",
    description:
      "The only node where place_order exists. Requires a confirmed preview id and re-checks cart hash, budget and high-value acknowledgements.",
    tools: ["place_order"],
    x: 360,
    y: 510,
  },
  {
    id: "tracking_node",
    label: "Tracking",
    short: "Track",
    description:
      "Deterministic track_order call. Pushes status updates into chat and starts the live tracking loop after an order is placed.",
    tools: ["track_order"],
    x: 120,
    y: 510,
  },
];

export interface GraphEdge {
  from: GraphNodeId | "start" | "end";
  to: GraphNodeId | "end";
  dashed?: boolean;
}

export const GENIE_EDGES: ReadonlyArray<GraphEdge> = [
  { from: "router", to: "clarifier", dashed: true },
  { from: "router", to: "search_agent", dashed: true },
  { from: "router", to: "cart_agent", dashed: true },
  { from: "router", to: "confirmation_node", dashed: true },
  { from: "router", to: "tracking_node", dashed: true },
  { from: "search_agent", to: "cart_agent", dashed: true },
  { from: "cart_agent", to: "verifier", dashed: true },
  { from: "verifier", to: "preview_node", dashed: true },
  { from: "preview_node", to: "confirmation_node", dashed: true },
  { from: "confirmation_node", to: "order_node", dashed: true },
  { from: "confirmation_node", to: "cart_agent", dashed: true },
  { from: "confirmation_node", to: "verifier", dashed: true },
  { from: "order_node", to: "tracking_node", dashed: true },
];

export const NODE_BY_ID: Record<GraphNodeId, GraphNodeMeta> = Object.fromEntries(
  GENIE_NODES.map((node) => [node.id, node]),
) as Record<GraphNodeId, GraphNodeMeta>;

const TOOL_TO_NODE: Record<string, GraphNodeId> = {
  search_restaurants: "search_agent",
  get_menu: "search_agent",
  add_to_cart: "cart_agent",
  preview_order: "preview_node",
  place_order: "order_node",
  track_order: "tracking_node",
  cancel_order: "order_node",
};

export function nodeForTool(tool: string, seenViewCart = false): GraphNodeId {
  if (tool === "view_cart") return seenViewCart ? "verifier" : "router";
  return TOOL_TO_NODE[tool] ?? "router";
}

export function nodeForLiveEvent(
  event: AgentEvent,
  previous: GraphNodeId = "router",
): GraphNodeId {
  if (event.type === "tool_call") {
    const tool = (event as { tool?: string }).tool || "";
    if (tool === "view_cart") return previous === "cart_agent" ? "verifier" : previous;
    return nodeForTool(tool);
  }
  if (event.type === "confirmation_request") return "confirmation_node";
  if (event.type === "order_update") return "tracking_node";
  if (event.type === "error") return previous;
  if (event.type === "tool_result") {
    const tool = (event as { tool?: string }).tool || "";
    if (tool === "place_order") return "order_node";
    if (tool === "view_cart" && previous === "cart_agent") return "verifier";
  }
  return previous;
}

export interface TraceFixtureTurn {
  userMessage: string;
  events: AgentEvent[];
}

export interface TraceFixture {
  id: string;
  title: string;
  description: string;
  profile?: { diet?: string; allergens?: string[]; city?: string };
  turns: TraceFixtureTurn[];
}

export interface ReplayFrame {
  index: number;
  node: GraphNodeId;
  visited: GraphNodeId[];
  summary: string;
  eventType: string;
  userMessage?: string;
  tool?: string;
  ok?: boolean;
  errorCode?: string;
  cart?: Cart | null;
  orderStatus?: OrderStatus;
}

function eventSummary(event: AgentEvent): string {
  switch (event.type) {
    case "token": {
      const delta = (event as { delta?: string; done?: boolean }).delta || "";
      if (!delta) return "Reply finished";
      const clean = delta.replace(/\s+/g, " ").trim();
      return `Reply: ${clean.length > 90 ? `${clean.slice(0, 90)}…` : clean}`;
    }
    case "tool_call":
      return `call ${(event as { tool?: string }).tool || "tool"}()`;
    case "tool_result": {
      const typed = event as {
        tool?: string;
        ok?: boolean;
        error?: { code?: string; message?: string };
      };
      if (typed.ok) return `${typed.tool || "tool"} ok`;
      return `${typed.tool || "tool"} blocked: ${typed.error?.code || "error"}`;
    }
    case "confirmation_request":
      return "confirmation_request — waiting for explicit yes";
    case "order_update":
      return `order_update — ${(event as { status?: string }).status || "status"}`;
    case "cart_update":
      return "cart_update snapshot";
    case "error":
      return `error ${(event as { code?: string }).code || ""}`.trim();
    default:
      return event.type;
  }
}

/** Expands recorded SSE events into graph-node frames for deterministic replay. */
export function deriveReplayFrames(fixture: TraceFixture): ReplayFrame[] {
  const frames: ReplayFrame[] = [];
  const visited: GraphNodeId[] = [];
  const callNodes = new Map<string, GraphNodeId>();
  let cart: Cart | null = null;
  let orderStatus: OrderStatus | undefined;

  const push = (frame: Omit<ReplayFrame, "index" | "visited">) => {
    if (!visited.includes(frame.node)) visited.push(frame.node);
    frames.push({ ...frame, index: frames.length, visited: [...visited] });
  };

  for (const turn of fixture.turns) {
    push({
      node: "router",
      summary: `You: ${turn.userMessage}`,
      eventType: "user_message",
      userMessage: turn.userMessage,
    });
    let current: GraphNodeId = "router";
    let toolCallCount = 0;

    for (const event of turn.events) {
      let node: GraphNodeId = current;
      if (event.type === "tool_call") {
        const tool = (event as { tool?: string; call_id?: string }).tool || "";
        const callId = (event as { call_id?: string }).call_id || "";
        node =
          tool === "view_cart"
            ? toolCallCount === 0
              ? "router"
              : "verifier"
            : nodeForTool(tool, true);
        toolCallCount += 1;
        if (callId) callNodes.set(callId, node);
      } else if (event.type === "tool_result") {
        const caseEvent = event as { call_id?: string; tool?: string };
        node = (caseEvent.call_id && callNodes.get(caseEvent.call_id)) || current;
      } else if (event.type === "confirmation_request") {
        node = "confirmation_node";
      } else if (event.type === "order_update") {
        node = "tracking_node";
        orderStatus = (event as { status?: OrderStatus }).status;
      } else if (event.type === "cart_update") {
        const normalized = normalizeCart((event as { cart?: unknown }).cart);
        if (normalized) cart = normalized;
      }
      current = node;
      const typed = event as { tool?: string; ok?: boolean; error?: { code?: string } };
      push({
        node,
        summary: eventSummary(event),
        eventType: event.type,
        tool: typed.tool,
        ok: typed.ok,
        errorCode: typed.error?.code,
        cart: cart ? { ...cart } : cart,
        orderStatus,
      });
    }
  }
  return frames;
}

export function progressForOrderStatus(status: OrderStatus | null | undefined): number {
  switch (status) {
    case "PLACED":
      return 0.08;
    case "ACCEPTED":
      return 0.22;
    case "PREPARING":
      return 0.4;
    case "OUT_FOR_DELIVERY":
      return 0.72;
    case "DELIVERED":
      return 1;
    case "CANCELLED":
      return 0.12;
    default:
      return 0;
  }
}
