import { describe, expect, it } from "vitest";
import { buildReconnectUrl } from "../lib/agentStream";
import { createSeqDeduper } from "../lib/agentState";
import { parseAgentEvent } from "../lib/agentStream";

describe("createSeqDeduper", () => {
  it("accepts each seq once and exposes the reconnect cursor", () => {
    const dedupe = createSeqDeduper();

    expect([1, 2, 3].filter((seq) => dedupe.accept({ seq }))).toEqual([1, 2, 3]);
    expect(dedupe.lastSeq).toBe(3);
  });

  it("ignores replayed events after a reconnect and accepts only the missed tail", () => {
    const dedupe = createSeqDeduper();
    [1, 2, 3].forEach((seq) => dedupe.accept({ seq }));

    // A reconnect may replay from before the cursor (1..4); only 4 is new.
    const accepted = [1, 2, 3, 4].filter((seq) => dedupe.accept({ seq }));

    expect(accepted).toEqual([4]);
    expect(dedupe.lastSeq).toBe(4);
  });

  it("does not drop events that have no seq", () => {
    const dedupe = createSeqDeduper();
    expect(dedupe.accept({})).toBe(true);
    expect(dedupe.accept({})).toBe(true);
    expect(dedupe.lastSeq).toBe(0);
  });

  it("uses the dedupe cursor as the reconnect last_event_id", () => {
    const dedupe = createSeqDeduper();
    [1, 2, 3, 4].forEach((seq) => dedupe.accept({ seq }));
    expect(buildReconnectUrl("https://api.example.com/", "web s1", dedupe.lastSeq)).toBe(
      "https://api.example.com/api/agent/stream?session_id=web+s1&last_event_id=4",
    );
  });
});

describe("parseAgentEvent", () => {
  it("parses an SSE data payload and falls back to the event name", () => {
    const event = parseAgentEvent({
      event: "token",
      data: '{"type":"token","seq":2,"delta":"hi"}',
    });
    expect(event).toMatchObject({ type: "token", seq: 2, delta: "hi" });

    const fallback = parseAgentEvent({ event: "error", data: '{"code":"X"}' });
    expect(fallback).toMatchObject({ type: "error", code: "X" });
  });

  it("returns null for malformed or non-object data", () => {
    expect(parseAgentEvent({ event: "token", data: "not-json" })).toBeNull();
    expect(parseAgentEvent({ event: "token", data: "[1,2]" })).toBeNull();
  });
});
