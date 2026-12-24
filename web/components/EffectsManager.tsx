"use client";

import { useEffect } from "react";
import {
  EFFECTS_EVENT,
  applyEffectsClass,
  readStoredReduceEffects,
  systemPrefersReducedMotion,
} from "@/lib/effects";

export function EffectsManager() {
  useEffect(() => {
    const sync = () => {
      applyEffectsClass(readStoredReduceEffects(), systemPrefersReducedMotion());
    };
    sync();
    const query =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    query?.addEventListener?.("change", sync);
    window.addEventListener(EFFECTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      query?.removeEventListener?.("change", sync);
      window.removeEventListener(EFFECTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return null;
}
