import type { OrderUpdateEvent } from "./types";

const HISTORY_KEY = "twiggy.orderHistory.v1";
const MAX_ORDERS = 100;

export interface OrderHistoryItem {
  dish_id?: string;
  name: string;
  qty: number;
}

export interface OrderHistoryEntry {
  order_id: string;
  ts: number;
  items: OrderHistoryItem[];
}

function sanitizeEntries(raw: unknown): OrderHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: OrderHistoryEntry[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    if (typeof record.order_id !== "string" || !record.order_id) continue;
    if (typeof record.ts !== "number" || !Number.isFinite(record.ts)) continue;
    if (!Array.isArray(record.items)) continue;
    const items: OrderHistoryItem[] = [];
    for (const item of record.items) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      if (typeof row.name !== "string" || !row.name.trim()) continue;
      const qty = typeof row.qty === "number" && Number.isFinite(row.qty) && row.qty > 0 ? row.qty : 1;
      items.push({
        dish_id: typeof row.dish_id === "string" ? row.dish_id : undefined,
        name: row.name,
        qty,
      });
    }
    if (items.length > 0) entries.push({ order_id: record.order_id, ts: record.ts, items });
  }
  return entries.slice(-MAX_ORDERS);
}

export function loadOrderHistory(): OrderHistoryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    return sanitizeEntries(JSON.parse(raw));
  } catch {
    return [];
  }
}

function saveOrderHistory(entries: OrderHistoryEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(-MAX_ORDERS)));
  } catch {
    // Storage can be blocked; history is best-effort.
  }
}

function eventTimestamp(event: OrderUpdateEvent, fallback: number): number {
  if (typeof event.ts === "string") {
    const parsed = Date.parse(event.ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** Stores ordered dishes from an order_update event, keyed by order id. */
export function recordOrderUpdate(
  event: OrderUpdateEvent,
  now = Date.now(),
): OrderHistoryEntry[] {
  if (!event || event.type !== "order_update" || typeof event.order_id !== "string" || !event.order_id) {
    return loadOrderHistory();
  }
  const rawItems = Array.isArray(event.items) ? event.items : [];
  const items: OrderHistoryItem[] = [];
  for (const item of rawItems) {
    if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
    const qty = typeof item.qty === "number" && Number.isFinite(item.qty) && item.qty > 0 ? item.qty : 1;
    items.push({
      dish_id: typeof item.dish_id === "string" ? item.dish_id : undefined,
      name: item.name,
      qty,
    });
  }
  const entries = loadOrderHistory();
  if (items.length === 0) return entries;

  const existing = entries.find((entry) => entry.order_id === event.order_id);
  const nextEntry: OrderHistoryEntry = {
    order_id: event.order_id,
    ts: existing?.ts ?? eventTimestamp(event, now),
    items,
  };
  const next = existing
    ? entries.map((entry) => (entry.order_id === event.order_id ? nextEntry : entry))
    : [...entries, nextEntry];
  saveOrderHistory(next);
  return next.slice(-MAX_ORDERS);
}
