import { TOOL_LABELS } from "./constants";
import { friendlyAgentError } from "./messages";
import {
  applyToolCall,
  applyToolResult,
  extractConfirmation,
  mergeResults,
  resolveConfirmation,
} from "./turnState";
import type {
  AgentEvent,
  AgentErrorEvent,
  Cart,
  CartItem,
  CartUpdateEvent,
  ChatMessage,
  ConfirmationCardState,
  ConfirmationRequestEvent,
  OrderItem,
  OrderStatus,
  OrderTimelineEntry,
  OrderTrackerState,
  OrderUpdateEvent,
  SessionSnapshot,
  TokenEvent,
  ToolCallEvent,
  ToolResultEvent,
} from "./types";

export const ORDER_STEPS: ReadonlyArray<OrderStatus> = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

// The backend emits this marker as a token fallback when every model provider fails.
export const PROVIDER_FAILURE_MARKER = "having trouble reaching the assistant service";

const ACTIVE_ORDER_STATUSES: ReadonlyArray<OrderStatus> = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
];

export interface SessionState {
  messages: ChatMessage[];
  cart: Cart | null;
  orders: OrderTrackerState[];
  lastSeq: number;
  seenSeqs: number[];
}

export type SessionAction =
  | { type: "hydrate"; state: SessionState }
  | {
      type: "startTurn";
      userText: string;
      userId: string;
      assistantId: string;
      responseCardId?: string;
      retry?: boolean;
      now?: number;
    }
  | {
      type: "event";
      event: AgentEvent;
      assistantId?: string | null;
      confirmationCardId?: string;
      mode?: "turn" | "order-only";
    }
  | { type: "streamError"; assistantId: string; error: string; code?: string }
  | { type: "finalize"; assistantId: string; providerErrorCode?: string }
  | { type: "newChat" };

export function emptyCart(): Cart {
  return {
    items: [],
    total: 0,
    restaurant: null,
    violations: [],
    empty: true,
    over_budget: false,
    budget: null,
    address: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function optionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string") return value;
  return undefined;
}

const KNOWN_STATUSES = new Set<string>([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && KNOWN_STATUSES.has(value);
}

/** Normalizes a cart payload; an empty or zero-total payload becomes an empty cart. */
export function normalizeCart(raw: unknown): Cart | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.items)) {
    if (Object.keys(raw).length === 0) return emptyCart();
    return null;
  }

  const items: CartItem[] = [];
  for (const item of raw.items) {
    if (!isRecord(item)) continue;
    const dish_id = typeof item.dish_id === "string" ? item.dish_id : "";
    const name = typeof item.name === "string" ? item.name : dish_id;
    const qty = typeof item.qty === "number" && Number.isFinite(item.qty) ? item.qty : 0;
    const price = typeof item.price === "number" && Number.isFinite(item.price) ? item.price : 0;
    const line_total =
      typeof item.line_total === "number" && Number.isFinite(item.line_total)
        ? item.line_total
        : price * qty;
    if (!dish_id && !name) continue;
    items.push({
      dish_id: dish_id || name,
      name,
      qty,
      price,
      line_total,
      veg_type: typeof item.veg_type === "string" ? item.veg_type : undefined,
      spice_level: typeof item.spice_level === "number" ? item.spice_level : undefined,
      allergens: Array.isArray(item.allergens)
        ? item.allergens.filter((value): value is string => typeof value === "string")
        : undefined,
    });
  }

  const violations = Array.isArray(raw.violations) ? raw.violations : [];
  const total =
    typeof raw.total === "number" && Number.isFinite(raw.total)
      ? raw.total
      : items.reduce((sum, item) => sum + item.line_total, 0);
  const restaurant = isRecord(raw.restaurant)
    ? {
        id: typeof raw.restaurant.id === "string" ? raw.restaurant.id : undefined,
        name: typeof raw.restaurant.name === "string" ? raw.restaurant.name : undefined,
        city: typeof raw.restaurant.city === "string" ? raw.restaurant.city : undefined,
        cuisine: typeof raw.restaurant.cuisine === "string" ? raw.restaurant.cuisine : undefined,
        is_open:
          typeof raw.restaurant.is_open === "boolean" ? raw.restaurant.is_open : undefined,
      }
    : null;

  const empty = items.length === 0;
  return {
    items,
    total: empty ? 0 : total,
    restaurant,
    violations: violations as Cart["violations"],
    empty,
    over_budget: typeof raw.over_budget === "boolean" ? raw.over_budget : false,
    budget: optionalNumber(raw.budget) ?? null,
    address: optionalString(raw.address) ?? null,
  };
}

function statusRank(status: OrderStatus): number {
  if (status === "CANCELLED") return ORDER_STEPS.length + 1;
  const index = ORDER_STEPS.indexOf(status);
  return index === -1 ? -1 : index;
}

function mergeOrderTimeline(
  existing: OrderTimelineEntry[],
  incoming: unknown,
  status: OrderStatus,
  ts: string | null | undefined,
): OrderTimelineEntry[] {
  const byStatus = new Map<OrderStatus, OrderTimelineEntry>();
  for (const entry of existing) {
    if (isOrderStatus(entry.status)) byStatus.set(entry.status, entry);
  }
  if (Array.isArray(incoming)) {
    for (const entry of incoming) {
      if (!isRecord(entry) || !isOrderStatus(entry.status)) continue;
      const at = typeof entry.at === "string" ? entry.at : ts || new Date().toISOString();
      byStatus.set(entry.status, { status: entry.status, at });
    }
  }
  if (!byStatus.has(status)) {
    byStatus.set(status, { status, at: ts || new Date().toISOString() });
  }
  return Array.from(byStatus.values()).sort(
    (a, b) => statusRank(a.status) - statusRank(b.status),
  );
}

function sanitizeOrderItems(raw: unknown): OrderItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: OrderItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === "string" ? item.name : "";
    if (!name) continue;
    items.push({
      dish_id: typeof item.dish_id === "string" ? item.dish_id : undefined,
      name,
      qty:
        typeof item.qty === "number" && Number.isFinite(item.qty)
          ? item.qty
          : 1,
    });
  }
  return items;
}

/** Merges a new order_update into the existing tracker for that order. */
export function applyOrderUpdate(
  existing: OrderTrackerState | undefined,
  event: OrderUpdateEvent,
): OrderTrackerState {
  const incomingStatus = isOrderStatus(event.status) ? event.status : existing?.status ?? null;
  if (!incomingStatus) {
    return {
      order_id: event.order_id,
      status: null,
      timeline: existing?.timeline ?? [],
      items: existing?.items ?? [],
      total: existing?.total ?? null,
      eta_minutes: existing?.eta_minutes ?? null,
      eta_remaining_minutes: existing?.eta_remaining_minutes ?? null,
      cancellable: false,
      needsTrack: existing?.needsTrack ?? true,
      updatedAt: event.ts ?? existing?.updatedAt ?? null,
    };
  }

  let nextStatus = incomingStatus;
  if (existing?.status) {
    if (existing.status === "CANCELLED") {
      nextStatus = "CANCELLED";
    } else if (incomingStatus === "CANCELLED") {
      nextStatus = "CANCELLED";
    } else if (statusRank(incomingStatus) < statusRank(existing.status)) {
      nextStatus = existing.status;
    }
  }

  const timeline = mergeOrderTimeline(
    existing?.timeline ?? [],
    event.timeline,
    incomingStatus,
    event.ts,
  );
  const items = sanitizeOrderItems(event.items) ?? existing?.items ?? [];
  const etaMinutes = optionalNumber(event.eta_minutes);
  const etaRemaining = optionalNumber(event.eta_remaining_minutes);
  const cancellable =
    nextStatus === "DELIVERED" || nextStatus === "CANCELLED"
      ? false
      : typeof event.cancellable === "boolean"
        ? event.cancellable
        : nextStatus === "PLACED" || nextStatus === "ACCEPTED";

  return {
    order_id: event.order_id,
    status: nextStatus,
    previous_status: event.previous_status ?? existing?.previous_status ?? null,
    timeline,
    items,
    total: optionalNumber(event.total) ?? existing?.total ?? null,
    eta_minutes: etaMinutes !== undefined ? etaMinutes : existing?.eta_minutes ?? null,
    eta_remaining_minutes:
      etaRemaining !== undefined ? etaRemaining : existing?.eta_remaining_minutes ?? null,
    cancellable,
    needsTrack: false,
    updatedAt: event.ts ?? existing?.updatedAt ?? null,
  };
}

export function createPlaceholderOrder(orderId: string): OrderTrackerState {
  return {
    order_id: orderId,
    status: null,
    timeline: [],
    items: [],
    total: null,
    eta_minutes: null,
    eta_remaining_minutes: null,
    cancellable: false,
    needsTrack: true,
    updatedAt: null,
  };
}

function historyMessages(snapshot: SessionSnapshot): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const history = Array.isArray(snapshot.history) ? snapshot.history : [];
  history.forEach((entry, index) => {
    if (!entry || typeof entry.content !== "string") return;
    if (entry.role !== "user" && entry.role !== "assistant") return;
    if (!entry.content.trim() && entry.role === "assistant") {
      // Keep empty assistant placeholders out of restored history.
      return;
    }
    messages.push({
      id: `history-${entry.turn ?? 0}-${index}-${entry.role}`,
      role: entry.role,
      content: entry.content,
      status: "done",
    });
  });
  return messages;
}

function restoredConfirmation(
  pending: SessionSnapshot["pending_preview"],
): ConfirmationCardState | null {
  if (!isRecord(pending)) return null;
  const hasContent =
    typeof pending.confirmation_id === "string" ||
    typeof pending.total === "number" ||
    Array.isArray(pending.items);
  if (!hasContent) return null;
  const event = {
    ...(pending as Record<string, unknown>),
    type: "confirmation_request",
  } as ConfirmationRequestEvent;
  const cardId = `restore-confirm-${String(pending.confirmation_id ?? "pending")}`;
  return extractConfirmation(event, cardId);
}

/** Rebuilds chat/cart/order state from GET /api/agent/sessions/{id}. */
export function createSessionState(
  snapshot: SessionSnapshot,
  cartOverride?: Cart | null,
): SessionState {
  const messages = historyMessages(snapshot);
  const cart = normalizeCart(cartOverride ?? snapshot.cart);
  const orders: OrderTrackerState[] = [];

  const confirmation = restoredConfirmation(snapshot.pending_preview);
  if (confirmation) {
    const last = messages[messages.length - 1];
    if (last && last.role === "assistant" && !last.confirmation) {
      last.confirmation = confirmation;
    } else {
      messages.push({
        id: `restore-pending-${confirmation.confirmation_id ?? "preview"}`,
        role: "assistant",
        content: "",
        status: "done",
        confirmation,
      });
    }
  }

  const lastOrderId =
    typeof snapshot.last_order_id === "string" && snapshot.last_order_id.trim()
      ? snapshot.last_order_id.trim()
      : null;
  if (lastOrderId) {
    const placeholder = createPlaceholderOrder(lastOrderId);
    orders.push(placeholder);
    const last = messages[messages.length - 1];
    if (last && last.role === "assistant" && !last.confirmation && !last.order) {
      last.order = placeholder;
    } else {
      messages.push({
        id: `restore-order-${lastOrderId}`,
        role: "assistant",
        content: "",
        status: "done",
        order: placeholder,
      });
    }
  }

  return {
    messages,
    cart,
    orders,
    lastSeq:
      typeof snapshot.last_event_seq === "number" && Number.isFinite(snapshot.last_event_seq)
        ? snapshot.last_event_seq
        : 0,
    seenSeqs: [],
  };
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "hydrate":
      return action.state;

    case "newChat":
      return { messages: [], cart: null, orders: [], lastSeq: 0, seenSeqs: [] };

    case "startTurn": {
      let base = state.messages.map((message) => {
        if (!message.confirmation || message.confirmation.resolved) return message;
        const label =
          action.responseCardId && message.confirmation.cardId === action.responseCardId
            ? action.userText.toLowerCase() === "yes"
              ? "You said yes"
              : "You said no"
            : "Replied in chat";
        return {
          ...message,
          confirmation: resolveConfirmation(message.confirmation, label),
        };
      });

      if (action.retry) {
        base = base.slice();
        const last = base[base.length - 1];
        if (last && last.role === "assistant" && last.status === "error") base.pop();
        const prev = base[base.length - 1];
        if (prev && prev.role === "user") base.pop();
      }

      const userMessage: ChatMessage = {
        id: action.userId,
        role: "user",
        content: action.userText,
        status: "done",
        createdAt: action.now ?? Date.now(),
      };
      const assistantMessage: ChatMessage = {
        id: action.assistantId,
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: action.now ?? Date.now(),
      };
      return { ...state, messages: [...base, userMessage, assistantMessage] };
    }

    case "streamError":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === action.assistantId
            ? {
                ...message,
                status: "error",
                error: action.error,
                errorCode: action.code,
                activity: undefined,
              }
            : message,
        ),
      };

    case "finalize":
      return {
        ...state,
        messages: state.messages.map((message) => {
          if (message.id !== action.assistantId) return message;
          if (message.status === "error") {
            return message.activity === undefined ? message : { ...message, activity: undefined };
          }
          if (message.content.toLowerCase().includes(PROVIDER_FAILURE_MARKER)) {
            const code = action.providerErrorCode || message.errorCode || "provider_unavailable";
            return {
              ...message,
              status: "error",
              content: "",
              error: friendlyAgentError(code),
              errorCode: code,
              activity: undefined,
            };
          }
          if (message.status === "streaming") {
            if (message.content.trim()) {
              return { ...message, status: "done", activity: undefined };
            }
            return {
              ...message,
              status: "error",
              error: "Genie finished without a reply. Please try again.",
              activity: undefined,
            };
          }
          return message.activity === undefined ? message : { ...message, activity: undefined };
        }),
      };

    case "event":
      return applyAgentEvent(state, action);
  }
}

function upsertOrderInMessages(
  messages: ChatMessage[],
  order: OrderTrackerState,
  assistantId?: string | null,
): ChatMessage[] {
  const existingIndex = messages.findIndex((message) => message.order?.order_id === order.order_id);
  if (assistantId) {
    const assistantIndex = messages.findIndex((message) => message.id === assistantId);
    if (assistantIndex !== -1) {
      const assistant = messages[assistantIndex];
      const next = messages.slice();
      if (!assistant.order || assistant.order.order_id === order.order_id) {
        next[assistantIndex] = { ...assistant, order };
        return next;
      }
      // Keep the existing card on the assistant message and append the new order
      // as its own tracker card.
      if (existingIndex !== -1) {
        next[existingIndex] = { ...next[existingIndex], order };
        return next;
      }
      next.push({
        id: `order-${order.order_id}`,
        role: "assistant",
        content: "",
        status: "done",
        order,
      });
      return next;
    }
  }
  if (existingIndex !== -1) {
    const next = messages.slice();
    next[existingIndex] = { ...next[existingIndex], order };
    return next;
  }
  return [
    ...messages,
    {
      id: `order-${order.order_id}`,
      role: "assistant",
      content: "",
      status: "done",
      order,
    },
  ];
}

function orderUpdateFromToolResult(event: ToolResultEvent): OrderUpdateEvent | null {
  if (!event.ok || !isRecord(event.result)) return null;
  const result = event.result;
  const orderId = typeof result.order_id === "string" ? result.order_id : null;
  if (!orderId || !isOrderStatus(result.status)) return null;
  const timeline = Array.isArray(result.timeline)
    ? (result.timeline as OrderTimelineEntry[])
    : undefined;
  return {
    type: "order_update",
    order_id: orderId,
    status: result.status,
    timeline,
    items: Array.isArray(result.items) ? (result.items as OrderItem[]) : undefined,
    total: optionalNumber(result.total) ?? null,
    eta_minutes: optionalNumber(result.eta_minutes) ?? null,
    eta_remaining_minutes: optionalNumber(result.eta_remaining_minutes) ?? null,
    cancellable: result.status === "PLACED" || result.status === "ACCEPTED",
    ts: event.ts,
  };
}

function applyAgentEvent(
  state: SessionState,
  action: Extract<SessionAction, { type: "event" }>,
): SessionState {
  const { event } = action;
  const mode = action.mode ?? "turn";

  let seenSeqs = state.seenSeqs;
  let lastSeq = state.lastSeq;
  if (typeof event.seq === "number" && Number.isFinite(event.seq)) {
    if (state.seenSeqs.includes(event.seq)) return state;
    seenSeqs = [...state.seenSeqs, event.seq];
    lastSeq = Math.max(lastSeq, event.seq);
  }

  const withSeq = (next: Partial<SessionState>): SessionState => ({
    ...state,
    ...next,
    seenSeqs,
    lastSeq,
  });

  const assistantId = action.assistantId ?? null;
  const updateAssistant = (updater: (message: ChatMessage) => ChatMessage): ChatMessage[] =>
    state.messages.map((message) => (message.id === assistantId ? updater(message) : message));

  if (event.type === "token") {
    if (mode === "order-only" || !assistantId) return withSeq({});
    const tokenEvent = event as TokenEvent;
    const delta = typeof tokenEvent.delta === "string" ? tokenEvent.delta : "";
    const done = Boolean(tokenEvent.done);
    return withSeq({
      messages: updateAssistant((message) => {
        if (message.status === "error") return message;
        return {
          ...message,
          content: delta ? message.content + delta : message.content,
          status: done ? "done" : message.status,
          activity: done ? undefined : message.activity,
        };
      }),
    });
  }

  if (event.type === "tool_call") {
    if (mode === "order-only" || !assistantId) return withSeq({});
    const toolEvent = event as ToolCallEvent;
    return withSeq({
      messages: updateAssistant((message) => ({
        ...message,
        activity: TOOL_LABELS[toolEvent.tool] ?? "Working on your order",
        trace: applyToolCall(message.trace, toolEvent),
      })),
    });
  }

  if (event.type === "tool_result") {
    if (mode === "order-only") return withSeq({});
    const resultEvent = event as ToolResultEvent;
    let cart = state.cart;
    let orders = state.orders;
    let messages = state.messages;
    if (assistantId) {
      messages = updateAssistant((message) => ({
        ...message,
        trace: applyToolResult(message.trace, resultEvent),
        results: mergeResults(message.results, resultEvent),
      }));
    }
    if (resultEvent.tool === "place_order" && resultEvent.ok) {
      // Clear immediately so a stale cart never lingers if the follow-up
      // cart_update is delayed or missed by a reconnect.
      cart = emptyCart();
    }
    if (resultEvent.tool === "cancel_order" && resultEvent.ok) {
      const orderEvent = orderUpdateFromToolResult(resultEvent);
      if (orderEvent) {
        const existing = orders.find((order) => order.order_id === orderEvent.order_id);
        const merged = applyOrderUpdate(existing, orderEvent);
        orders = existing
          ? orders.map((order) => (order.order_id === merged.order_id ? merged : order))
          : [...orders, merged];
        messages = upsertOrderInMessages(messages, merged, assistantId);
      }
    }
    return withSeq({ messages, cart, orders });
  }

  if (event.type === "cart_update") {
    const cartEvent = event as CartUpdateEvent;
    if (!cartEvent.cart) return withSeq({});
    const cart = normalizeCart(cartEvent.cart);
    if (!cart) return withSeq({});
    return withSeq({ cart });
  }

  if (event.type === "confirmation_request") {
    if (mode === "order-only" || !assistantId) return withSeq({});
    const eventTyped = event as ConfirmationRequestEvent;
    const cardId =
      action.confirmationCardId ?? `${assistantId}-confirm-${event.seq ?? Date.now()}`;
    const card = extractConfirmation(eventTyped, cardId);
    return withSeq({
      messages: updateAssistant((message) => ({
        ...message,
        confirmation: card,
        activity: undefined,
      })),
    });
  }

  if (event.type === "order_update") {
    const orderEvent = event as OrderUpdateEvent;
    const existing = state.orders.find((order) => order.order_id === orderEvent.order_id);
    const merged = applyOrderUpdate(existing, orderEvent);
    const orders = existing
      ? state.orders.map((order) => (order.order_id === merged.order_id ? merged : order))
      : [...state.orders, merged];
    const messages = upsertOrderInMessages(state.messages, merged, assistantId);
    return withSeq({ orders, messages });
  }

  if (event.type === "error") {
    if (mode === "order-only" || !assistantId) return withSeq({});
    const errorEvent = event as AgentErrorEvent;
    const friendly = friendlyAgentError(errorEvent.code);
    return withSeq({
      messages: updateAssistant((message) => ({
        ...message,
        status: "error",
        error: friendly,
        errorCode: errorEvent.code,
        activity: undefined,
      })),
    });
  }

  // Unknown event names are ignored by contract.
  return withSeq({});
}

export function isActiveOrderStatus(status: OrderStatus | null | undefined): boolean {
  return Boolean(status && ACTIVE_ORDER_STATUSES.includes(status));
}
