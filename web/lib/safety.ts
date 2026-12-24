export const SAFETY_SHIELD_CODES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "DISH_UNAVAILABLE",
  "DIFFERENT_RESTAURANT",
  "OVER_BUDGET",
  "HIGH_VALUE_ACK_REQUIRED",
  "CART_CHANGED",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_REQUIRED",
  "CANNOT_CANCEL",
  "EMPTY_CART",
]);

const SHIELD_TITLES: Record<string, string> = {
  ALLERGEN_CONFLICT: "Allergen shield",
  DIET_CONFLICT: "Diet shield",
  RESTAURANT_CLOSED: "Closed restaurant shield",
  DISH_UNAVAILABLE: "Unavailable dish shield",
  DIFFERENT_RESTAURANT: "One-restaurant shield",
  OVER_BUDGET: "Budget shield",
  HIGH_VALUE_ACK_REQUIRED: "High-value shield",
  CART_CHANGED: "Cart-change shield",
  CONFIRMATION_EXPIRED: "Expired preview shield",
  CONFIRMATION_INVALID: "Invalid preview shield",
  CONFIRMATION_REQUIRED: "Confirmation gate",
  CANNOT_CANCEL: "Cancel window shield",
  EMPTY_CART: "Empty cart shield",
};

export interface SafetyLogEntry {
  id: string;
  code: string;
  title: string;
  detail: string;
  tool?: string;
  at: number;
}

export function isSafetyShieldCode(code?: string | null): boolean {
  return Boolean(code && SAFETY_SHIELD_CODES.has(code));
}

export function safetyShieldTitle(code: string): string {
  return SHIELD_TITLES[code] || "Safety shield";
}

export function safetyEntryFromToolError(
  tool: string | undefined,
  error: { code?: string; message?: string } | null | undefined,
  now = Date.now(),
): SafetyLogEntry | null {
  const code = error?.code || "";
  if (!isSafetyShieldCode(code)) return null;
  return {
    id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
    code,
    title: safetyShieldTitle(code),
    detail: error?.message?.trim() || code.replaceAll("_", " "),
    tool,
    at: now,
  };
}
