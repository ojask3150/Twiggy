export interface PointerGlowTarget {
  addEventListener(type: string, listener: (event: any) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: any) => void, options?: AddEventListenerOptions): void;
}

export interface PointerGlowElement {
  style: { setProperty(name: string, value: string): void };
}

export interface PointerGlowOptions {
  target: PointerGlowTarget;
  element: PointerGlowElement;
  isReduced?: () => boolean;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
}

export interface PointerGlowController {
  update(x: number, y: number): void;
  setActive(active: boolean): void;
  setPosition(x: number, y: number): void;
  setEnabled(enabled: boolean): void;
  destroy(): void;
  readonly pending: boolean;
}

/**
 * Coalesces pointer events into at most one style write per animation frame.
 * Only CSS variables used by transform/opacity are written.
 */
export function createPointerGlow(options: PointerGlowOptions): PointerGlowController {
  const raf =
    options.requestFrame ??
    (typeof requestAnimationFrame === "function"
      ? (cb: FrameRequestCallback) => requestAnimationFrame(cb)
      : (cb: FrameRequestCallback) => {
          cb(0);
          return 0;
        });
  const caf =
    options.cancelFrame ??
    (typeof cancelAnimationFrame === "function"
      ? (id: number) => cancelAnimationFrame(id)
      : () => undefined);
  const isReduced = options.isReduced ?? (() => false);

  let enabled = true;
  let frameId: number | null = null;
  let latestX = 0;
  let latestY = 0;
  let destroyed = false;

  const flush = () => {
    frameId = null;
    if (destroyed || !enabled || isReduced()) return;
    options.element.style.setProperty("--glow-x", `${latestX}px`);
    options.element.style.setProperty("--glow-y", `${latestY}px`);
  };

  const schedule = () => {
    if (frameId !== null || destroyed || !enabled || isReduced()) return;
    frameId = raf(() => flush());
  };

  const setPosition = (x: number, y: number) => {
    if (destroyed || !enabled || isReduced()) return;
    latestX = x;
    latestY = y;
    schedule();
  };

  const setActive = (active: boolean) => {
    if (destroyed) return;
    options.element.style.setProperty("--glow-opacity", active ? "1" : "0");
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!enabled || isReduced()) return;
    setActive(true);
    setPosition(event.clientX, event.clientY);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!enabled || isReduced()) return;
    setActive(true);
    setPosition(event.clientX, event.clientY);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch") setActive(false);
  };
  const onPointerCancel = () => setActive(false);
  const onLeave = () => setActive(false);

  options.target.addEventListener("pointermove", onPointerMove, { passive: true });
  options.target.addEventListener("pointerdown", onPointerDown, { passive: true });
  options.target.addEventListener("pointerup", onPointerUp, { passive: true });
  options.target.addEventListener("pointercancel", onPointerCancel, { passive: true });
  options.target.addEventListener("pointerleave", onLeave, { passive: true });

  return {
    update(x: number, y: number) {
      setActive(true);
      setPosition(x, y);
    },
    setActive,
    setPosition,
    setEnabled(next: boolean) {
      enabled = next;
      if (!enabled) {
        if (frameId !== null) {
          caf(frameId);
          frameId = null;
        }
        options.element.style.setProperty("--glow-opacity", "0");
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frameId !== null) {
        caf(frameId);
        frameId = null;
      }
      options.target.removeEventListener("pointermove", onPointerMove);
      options.target.removeEventListener("pointerdown", onPointerDown);
      options.target.removeEventListener("pointerup", onPointerUp);
      options.target.removeEventListener("pointercancel", onPointerCancel);
      options.target.removeEventListener("pointerleave", onLeave);
    },
    get pending() {
      return frameId !== null;
    },
  };
}
