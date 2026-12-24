export const REDUCE_EFFECTS_KEY = "twiggy.reduceEffects.v1";
export const EFFECTS_EVENT = "twiggy:effects-change";

export function systemPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function readStoredReduceEffects(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(REDUCE_EFFECTS_KEY) === "1";
  } catch {
    return false;
  }
}

export function applyEffectsClass(stored: boolean, system: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("reduce-effects", stored || system);
}

export function writeStoredReduceEffects(value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(REDUCE_EFFECTS_KEY, value ? "1" : "0");
  } catch {
    // Storage can be blocked; the toggle still applies for this page view.
  }
  applyEffectsClass(value, systemPrefersReducedMotion());
  window.dispatchEvent(new CustomEvent(EFFECTS_EVENT, { detail: { stored: value } }));
}

export function effectiveReduceEffects(): boolean {
  return readStoredReduceEffects() || systemPrefersReducedMotion();
}
