import { formatInr } from "./format";
import type {
  Cart,
  ConfirmationCardState,
  ConfirmationRequestEvent,
  DishResult,
  MenuResult,
  RestaurantResult,
  ToolCallEvent,
  ToolResultEvent,
  ToolTraceEntry,
  TurnResults,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

export function asDish(raw: unknown): DishResult | null {
  if (!isRecord(raw)) return null;
  const id = optionalString(raw.id);
  const name = optionalString(raw.name);
  if (!id || !name) return null;

  return {
    id,
    name,
    price: optionalNumber(raw.price) ?? 0,
    spice_level: optionalNumber(raw.spice_level),
    veg_type: optionalString(raw.veg_type),
    allergens: optionalStringArray(raw.allergens),
    prep_minutes: optionalNumber(raw.prep_minutes),
    eta_minutes: optionalNumber(raw.eta_minutes),
    rating: optionalNumber(raw.rating),
    jain_friendly: typeof raw.jain_friendly === "boolean" ? raw.jain_friendly : undefined,
    available: typeof raw.available === "boolean" ? raw.available : undefined,
    blocked: typeof raw.blocked === "boolean" ? raw.blocked : undefined,
    blocked_reason:
      typeof raw.blocked_reason === "string" || raw.blocked_reason === null
        ? (raw.blocked_reason as string | null)
        : undefined,
    blocked_code:
      typeof raw.blocked_code === "string" || raw.blocked_code === null
        ? (raw.blocked_code as string | null)
        : undefined,
    restaurant_id: optionalString(raw.restaurant_id),
  };
}

export function asRestaurant(raw: unknown): RestaurantResult | null {
  if (!isRecord(raw)) return null;
  const id = optionalString(raw.id);
  const name = optionalString(raw.name);
  if (!id || !name) return null;

  const samples = Array.isArray(raw.sample_matching_dishes)
    ? raw.sample_matching_dishes
        .map(asDish)
        .filter((dish): dish is DishResult => dish !== null)
    : undefined;

  return {
    id,
    name,
    city: optionalString(raw.city),
    cuisine: optionalString(raw.cuisine),
    rating: optionalNumber(raw.rating),
    open_hours: optionalString(raw.open_hours),
    is_open: typeof raw.is_open === "boolean" ? raw.is_open : undefined,
    price_band: optionalNumber(raw.price_band),
    eta_minutes: optionalNumber(raw.eta_minutes),
    distance_km: optionalNumber(raw.distance_km),
    matching_dishes_count: optionalNumber(raw.matching_dishes_count),
    out_of_area: typeof raw.out_of_area === "boolean" ? raw.out_of_area : undefined,
    sample_matching_dishes: samples,
  };
}

export function applyToolCall(
  trace: ToolTraceEntry[] | undefined,
  event: ToolCallEvent,
): ToolTraceEntry[] {
  const current = trace ?? [];
  if (current.some((entry) => entry.callId === event.call_id)) return current;
  return [
    ...current,
    {
      callId: event.call_id,
      tool: event.tool,
      arguments: event.arguments ?? {},
      status: "running",
    },
  ];
}

export function applyToolResult(
  trace: ToolTraceEntry[] | undefined,
  event: ToolResultEvent,
): ToolTraceEntry[] {
  const current = trace ?? [];
  const index = current.findIndex((entry) => entry.callId === event.call_id);
  const nextEntry: ToolTraceEntry = {
    callId: event.call_id,
    tool: event.tool,
    arguments: index >= 0 ? current[index].arguments : undefined,
    status: event.ok ? "done" : "error",
    ok: event.ok,
    result: event.result,
    error: event.error ?? null,
    latencyMs: event.latency_ms,
  };

  if (index === -1) return [...current, nextEntry];
  const next = current.slice();
  next[index] = { ...current[index], ...nextEntry };
  return next;
}

function extractSearchResults(
  result: unknown,
): { restaurants: RestaurantResult[]; total?: number; hint?: string | null } | null {
  if (!isRecord(result) || !Array.isArray(result.restaurants)) return null;
  const restaurants = result.restaurants
    .map(asRestaurant)
    .filter((item): item is RestaurantResult => item !== null);
  return {
    restaurants,
    total: optionalNumber(result.total),
    hint: typeof result.hint === "string" || result.hint === null ? result.hint : undefined,
  };
}

function extractMenuResult(result: unknown): MenuResult | null {
  if (!isRecord(result) || !Array.isArray(result.dishes)) return null;
  const dishes = result.dishes
    .map(asDish)
    .filter((item): item is DishResult => item !== null);
  return {
    restaurant: asRestaurant(result.restaurant),
    dishes,
    count: optionalNumber(result.count) ?? dishes.length,
  };
}

/** Merge successful search/menu tool results into the current turn's cards. */
export function mergeResults(
  current: TurnResults | undefined,
  event: ToolResultEvent,
): TurnResults | undefined {
  if (!event.ok) return current;

  if (event.tool === "search_restaurants") {
    const extracted = extractSearchResults(event.result);
    if (!extracted) return current;
    const byId = new Map<string, RestaurantResult>();
    for (const item of current?.restaurants ?? []) byId.set(item.id, item);
    for (const item of extracted.restaurants) byId.set(item.id, item);
    return {
      ...current,
      restaurants: Array.from(byId.values()),
      restaurantsTotal: extracted.total ?? current?.restaurantsTotal,
      restaurantsHint:
        extracted.hint !== undefined ? extracted.hint : current?.restaurantsHint,
    };
  }

  if (event.tool === "get_menu") {
    const extracted = extractMenuResult(event.result);
    if (!extracted) return current;
    return {
      ...current,
      menu: {
        restaurant: extracted.restaurant ?? null,
        dishes: extracted.dishes,
        count: extracted.count ?? extracted.dishes.length,
      },
    };
  }

  return current;
}

function inferStage(event: ConfirmationRequestEvent): string {
  const explicit = event.stage?.trim();
  if (explicit) return explicit;
  const question = (event.question || "").toLowerCase();
  if (/above\s*(?:rs\.?|₹)?\s*2000|high[- ]value|reply yes again/.test(question)) {
    return "high_value_ack";
  }
  if (/exceeds your budget|over[- ]budget|proceed over budget/.test(question)) {
    return "over_budget_ack";
  }
  return "confirm";
}

export function extractConfirmation(
  event: ConfirmationRequestEvent,
  cardId: string,
): ConfirmationCardState {
  return {
    cardId,
    confirmation_id: event.confirmation_id ?? null,
    expires_at: event.expires_at ?? null,
    restaurant: event.restaurant ?? null,
    items: Array.isArray(event.items) ? event.items : [],
    total: optionalNumber(event.total) ?? null,
    eta_minutes: optionalNumber(event.eta_minutes) ?? null,
    delivery_address: event.delivery_address ?? null,
    requires_high_value_ack: Boolean(event.requires_high_value_ack),
    over_budget: Boolean(event.over_budget),
    budget: optionalNumber(event.budget) ?? null,
    question: event.question?.trim() || "Place this order?",
    stage: inferStage(event),
    resolved: false,
    responseLabel: null,
  };
}

export function resolveConfirmation(
  confirmation: ConfirmationCardState,
  label: string,
): ConfirmationCardState {
  return { ...confirmation, resolved: true, responseLabel: label };
}

export function cartItemCount(cart: Cart | null | undefined): number {
  if (!cart?.items) return 0;
  return cart.items.reduce((sum, item) => sum + (Number.isFinite(item.qty) ? item.qty : 0), 0);
}

export function blockedMessage(dish: DishResult): string {
  const reason = dish.blocked_reason?.trim();
  if (reason) {
    const cleaned = reason.includes(":") ? reason.slice(reason.indexOf(":") + 1).trim() : reason;
    return cleaned.toLowerCase().startsWith("blocked") ? cleaned : `Blocked: ${cleaned}`;
  }
  switch (dish.blocked_code) {
    case "ALLERGEN_CONFLICT":
      return "Blocked: allergen conflict";
    case "DIET_CONFLICT":
      return "Blocked: diet conflict";
    case "DISH_UNAVAILABLE":
      return "Blocked: unavailable";
    default:
      return "Blocked for your profile";
  }
}

function resultRecord(entry: ToolTraceEntry): Record<string, unknown> | null {
  return isRecord(entry.result) ? entry.result : null;
}

/** Short, plain-text result summary for the secondary trace panel. */
export function summarizeToolResult(entry: ToolTraceEntry): string {
  if (entry.status === "running") return "Running...";
  if (entry.status === "error") {
    const code = entry.error?.code || "ERROR";
    const message = entry.error?.message || "Tool call failed";
    return `${code}: ${message}`;
  }

  const result = resultRecord(entry);
  if (!result) return "Completed";

  switch (entry.tool) {
    case "search_restaurants": {
      const total = optionalNumber(result.total) ?? 0;
      const names = Array.isArray(result.restaurants)
        ? result.restaurants
            .map((item) => (isRecord(item) ? optionalString(item.name) : undefined))
            .filter((name): name is string => Boolean(name))
            .slice(0, 2)
        : [];
      return `${total} restaurant${total === 1 ? "" : "s"}${names.length ? ` · ${names.join(", ")}` : ""}`;
    }
    case "get_menu": {
      const count = optionalNumber(result.count) ?? (Array.isArray(result.dishes) ? result.dishes.length : 0);
      const restaurant = isRecord(result.restaurant) ? optionalString(result.restaurant.name) : undefined;
      return `${count} dish${count === 1 ? "" : "es"}${restaurant ? ` · ${restaurant}` : ""}`;
    }
    case "view_cart":
    case "add_to_cart": {
      const items = Array.isArray(result.items) ? result.items.length : 0;
      return `${items} item${items === 1 ? "" : "s"} · ${formatInr(optionalNumber(result.total) ?? 0)}`;
    }
    case "preview_order":
      return `Total ${formatInr(optionalNumber(result.total) ?? 0)} · ETA ${optionalNumber(result.eta_minutes) ?? "?"} min`;
    case "place_order":
      return `Order ${optionalString(result.order_id) ?? "placed"} · ${optionalString(result.status) ?? "PLACED"}`;
    case "track_order":
      return `${optionalString(result.status) ?? "Status"} · ETA ${optionalNumber(result.eta_remaining_minutes) ?? "?"} min`;
    case "cancel_order":
      return `${optionalString(result.status) ?? "CANCELLED"}`;
    default:
      return "Completed";
  }
}
