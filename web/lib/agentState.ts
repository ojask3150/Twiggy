import type { AgentEvent, AgentEventBase } from "./types";

/**
 * Accepts each event seq once. Reconnect replays may include events that were
 * already applied; this keeps the reducer idempotent across those replays.
 */
export function createSeqDeduper() {
  const seen = new Set<number>();
  let lastSeq = 0;

  return {
    accept(event: Pick<AgentEventBase, "seq">): boolean {
      const seq = event.seq;
      if (typeof seq !== "number" || !Number.isFinite(seq)) return true;
      if (seen.has(seq)) return false;
      seen.add(seq);
      if (seq > lastSeq) lastSeq = seq;
      return true;
    },
    get lastSeq(): number {
      return lastSeq;
    },
    reset(): void {
      seen.clear();
      lastSeq = 0;
    },
  };
}

export function eventSeq(event: AgentEvent): number | null {
  return typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : null;
}
