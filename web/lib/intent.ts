import { CUISINES, type Cuisine } from "./constants";
import type { Allergen, City, Diet } from "./types";

export type DiscoveryIntent =
  | { kind: "cuisine"; cuisine: Cuisine | "All"; savedAt: number }
  | { kind: "dish"; dishName: string; cuisine: Cuisine; savedAt: number };

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const INTENT_KEY = "twiggy.intent.v1";
export const CHAT_DRAFT_KEY = "twiggy.chatDraft.v1";
export const GUEST_PREFS_KEY = "twiggy.guestPrefs.v1";

function sessionStore(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function localStore(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isCuisine(value: unknown): value is Cuisine {
  return typeof value === "string" && (CUISINES as ReadonlyArray<string>).includes(value);
}

export function saveIntent(
  intent:
    | { kind: "cuisine"; cuisine: Cuisine | "All" }
    | { kind: "dish"; dishName: string; cuisine: Cuisine },
  storage: StorageLike | null = sessionStore(),
): DiscoveryIntent | null {
  if (!storage) return null;
  const payload: DiscoveryIntent = { ...intent, savedAt: Date.now() };
  try {
    storage.setItem(INTENT_KEY, JSON.stringify(payload));
    return payload;
  } catch {
    return null;
  }
}

export function loadIntent(storage: StorageLike | null = sessionStore()): DiscoveryIntent | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiscoveryIntent>;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.kind === "cuisine") {
      if (parsed.cuisine === "All" || isCuisine(parsed.cuisine)) {
        return {
          kind: "cuisine",
          cuisine: parsed.cuisine,
          savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
        };
      }
      return null;
    }
    if (parsed.kind === "dish") {
      const dishName = typeof parsed.dishName === "string" ? parsed.dishName.trim() : "";
      if (dishName && isCuisine(parsed.cuisine)) {
        return {
          kind: "dish",
          dishName,
          cuisine: parsed.cuisine,
          savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function clearIntent(storage: StorageLike | null = sessionStore()): void {
  if (!storage) return;
  try {
    storage.removeItem(INTENT_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/** Converts a stored intent into Home's active filter values. */
export function intentToFilter(intent: DiscoveryIntent | null): {
  cuisine: Cuisine | "All";
  query: string;
} {
  if (!intent) return { cuisine: "All", query: "" };
  if (intent.kind === "cuisine") return { cuisine: intent.cuisine, query: "" };
  return { cuisine: intent.cuisine, query: intent.dishName };
}

export function intentLabel(intent: DiscoveryIntent | null): string {
  if (!intent) return "All cuisines";
  if (intent.kind === "cuisine") {
    return intent.cuisine === "All" ? "All cuisines" : intent.cuisine;
  }
  return intent.dishName;
}

export function saveChatDraft(text: string, storage: StorageLike | null = sessionStore()): void {
  if (!storage) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    storage.setItem(CHAT_DRAFT_KEY, trimmed);
  } catch {
    // Ignore storage errors; chat still opens without a draft.
  }
}

export function takeChatDraft(storage: StorageLike | null = sessionStore()): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(CHAT_DRAFT_KEY);
    storage.removeItem(CHAT_DRAFT_KEY);
    const trimmed = (value || "").trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

export interface GuestPrefs {
  diet?: Diet;
  allergens?: Allergen[];
  city?: City;
  budget?: number | null;
}

export function loadGuestPrefs(storage: StorageLike | null = localStore()): GuestPrefs | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(GUEST_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const prefs: GuestPrefs = {};
    if (typeof parsed.diet === "string") prefs.diet = parsed.diet as Diet;
    if (Array.isArray(parsed.allergens)) {
      prefs.allergens = parsed.allergens.filter((item): item is Allergen => typeof item === "string");
    }
    if (typeof parsed.city === "string") prefs.city = parsed.city as City;
    if (typeof parsed.budget === "number" && Number.isFinite(parsed.budget)) {
      prefs.budget = parsed.budget;
    }
    return prefs;
  } catch {
    return null;
  }
}

export function saveGuestPrefs(
  prefs: GuestPrefs,
  storage: StorageLike | null = localStore(),
): void {
  if (!storage) return;
  try {
    storage.setItem(GUEST_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors.
  }
}
