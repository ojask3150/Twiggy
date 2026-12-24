"use client";

import { useEffect, useRef } from "react";
import { createPointerGlow, type PointerGlowController } from "@/lib/pointerGlow";
import { useReduceEffects } from "@/lib/useReduceEffects";

export function GradientCursor() {
  const ref = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<PointerGlowController | null>(null);
  const { reduced } = useReduceEffects();

  useEffect(() => {
    const el = ref.current;
    if (!el || reduced) return;
    const controller = createPointerGlow({ target: window, element: el });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [reduced]);

  return <div ref={ref} className="cursor-glow" aria-hidden="true" />;
}
