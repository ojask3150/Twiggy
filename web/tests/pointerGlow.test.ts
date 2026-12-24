import { describe, expect, it, vi } from "vitest";
import { createPointerGlow } from "../lib/pointerGlow";

function makeHarness(reduced = false) {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const target = {
    addEventListener: vi.fn((type: string, listener: (event: any) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: any) => void) => {
      listeners.get(type)?.delete(listener);
    }),
  };
  const values = new Map<string, string>();
  const element = {
    style: {
      setProperty: vi.fn((name: string, value: string) => {
        values.set(name, value);
      }),
    },
  };
  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  });
  const cancelFrame = vi.fn((id: number) => {
    frames.delete(id);
  });
  const emit = (type: string, event: any) => {
    listeners.get(type)?.forEach((listener) => listener(event));
  };
  const flush = () => {
    const pending = Array.from(frames.entries());
    frames.clear();
    for (const [, callback] of pending) callback(16);
  };
  const controller = createPointerGlow({
    target,
    element,
    isReduced: () => reduced,
    requestFrame,
    cancelFrame,
  });
  return { controller, target, element, values, requestFrame, cancelFrame, frames, emit, flush, listeners };
}

describe("pointer glow controller", () => {
  it("throttles pointer moves to one rAF update with the latest coordinates", () => {
    const h = makeHarness();
    h.emit("pointermove", { clientX: 10, clientY: 20, pointerType: "mouse" });
    h.emit("pointermove", { clientX: 40, clientY: 60, pointerType: "mouse" });
    h.emit("pointermove", { clientX: 80, clientY: 90, pointerType: "mouse" });

    expect(h.requestFrame).toHaveBeenCalledTimes(1);
    expect(h.controller.pending).toBe(true);
    expect(h.values.get("--glow-x")).toBeUndefined();

    h.flush();
    expect(h.values.get("--glow-x")).toBe("80px");
    expect(h.values.get("--glow-y")).toBe("90px");
    expect(h.values.get("--glow-opacity")).toBe("1");
    expect(h.controller.pending).toBe(false);

    h.emit("pointermove", { clientX: 5, clientY: 6, pointerType: "mouse" });
    expect(h.requestFrame).toHaveBeenCalledTimes(2);
  });

  it("removes every listener and cancels pending frames on cleanup", () => {
    const h = makeHarness();
    h.emit("pointermove", { clientX: 12, clientY: 34, pointerType: "mouse" });
    expect(h.controller.pending).toBe(true);

    h.controller.destroy();
    expect(h.cancelFrame).toHaveBeenCalledTimes(1);
    expect(h.controller.pending).toBe(false);
    expect(h.target.removeEventListener).toHaveBeenCalledWith("pointermove", expect.any(Function));
    expect(h.target.removeEventListener).toHaveBeenCalledWith("pointerdown", expect.any(Function));
    expect(h.target.removeEventListener).toHaveBeenCalledWith("pointerup", expect.any(Function));
    expect(h.target.removeEventListener).toHaveBeenCalledWith("pointercancel", expect.any(Function));
    expect(h.target.removeEventListener).toHaveBeenCalledWith("pointerleave", expect.any(Function));

    for (const set of h.listeners.values()) expect(set.size).toBe(0);
    h.emit("pointermove", { clientX: 99, clientY: 99, pointerType: "mouse" });
    expect(h.requestFrame).toHaveBeenCalledTimes(1);
  });

  it("does nothing when reduced motion is active", () => {
    const h = makeHarness(true);
    h.emit("pointermove", { clientX: 10, clientY: 20, pointerType: "mouse" });
    expect(h.requestFrame).not.toHaveBeenCalled();
    expect(h.element.style.setProperty).not.toHaveBeenCalled();
  });

  it("hides the glow after a touch pointer ends", () => {
    const h = makeHarness();
    h.emit("pointerdown", { clientX: 20, clientY: 30, pointerType: "touch" });
    h.flush();
    expect(h.values.get("--glow-opacity")).toBe("1");
    h.emit("pointerup", { pointerType: "touch" });
    expect(h.values.get("--glow-opacity")).toBe("0");
  });
});
