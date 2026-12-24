"use client";

import { useEffect, useRef, type RefObject } from "react";
import { useReduceEffects } from "./useReduceEffects";

/**
 * Subtle pointer tilt for cards. Only active with a fine hover pointer and when
 * reduced effects are off. Writes rotation angles as CSS variables.
 */
export function usePointerTilt<T extends HTMLElement>(maxDegrees = 4): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const { reduced } = useReduceEffects();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reset = () => {
      el.style.setProperty("--tilt-x", "0deg");
      el.style.setProperty("--tilt-y", "0deg");
    };
    const fine =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (reduced || !fine) {
      reset();
      return;
    }

    let frame: number | null = null;
    let nextX = 0;
    let nextY = 0;
    const apply = () => {
      frame = null;
      el.style.setProperty("--tilt-x", `${nextX.toFixed(2)}deg`);
      el.style.setProperty("--tilt-y", `${nextY.toFixed(2)}deg`);
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(apply);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const px = (event.clientX - rect.left) / rect.width - 0.5;
      const py = (event.clientY - rect.top) / rect.height - 0.5;
      nextY = Math.max(-1, Math.min(1, px)) * maxDegrees;
      nextX = Math.max(-1, Math.min(1, -py)) * maxDegrees;
      schedule();
    };
    const onLeave = () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
      reset();
    };

    el.addEventListener("pointermove", onMove, { passive: true });
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("pointercancel", onLeave);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("pointercancel", onLeave);
      reset();
    };
  }, [maxDegrees, reduced]);

  return ref;
}
