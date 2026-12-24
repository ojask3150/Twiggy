"use client";

import { useCallback, useEffect, useState } from "react";
import {
  EFFECTS_EVENT,
  readStoredReduceEffects,
  systemPrefersReducedMotion,
  writeStoredReduceEffects,
} from "./effects";

export function useReduceEffects() {
  const [stored, setStoredState] = useState(false);
  const [system, setSystem] = useState(false);

  useEffect(() => {
    const sync = () => {
      setStoredState(readStoredReduceEffects());
      setSystem(systemPrefersReducedMotion());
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

  const setStored = useCallback((value: boolean) => {
    writeStoredReduceEffects(value);
    setStoredState(value);
  }, []);

  return { stored, system, reduced: stored || system, setStored };
}
