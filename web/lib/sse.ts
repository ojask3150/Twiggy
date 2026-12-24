export interface SseMessage {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

/**
 * Incremental text/event-stream parser.
 *
 * It accepts arbitrary chunk boundaries, LF / CRLF / CR line endings, comments,
 * BOM, multi-line data fields and unknown fields. Events are dispatched on a
 * blank line. Call end() once when the stream closes to flush a final event.
 */
export class SseParser {
  private buffer = "";
  private eventName = "";
  private dataLines: string[] = [];
  private lastEventId: string | undefined;
  private retry: number | undefined;
  private firstChunk = true;

  /** The persistent SSE Last-Event-ID cursor (survives events without an id field). */
  get reconnectCursor(): string | undefined {
    return this.lastEventId;
  }

  /** Cursor formatted for a reconnect query/header; undefined when none was seen. */
  get cursorId(): string | undefined {
    return this.lastEventId;
  }

  feed(chunk: string): SseMessage[] {
    const out: SseMessage[] = [];
    if (!chunk) return out;

    if (this.firstChunk) {
      this.firstChunk = false;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }

    this.buffer += chunk;
    this.drain(out);
    return out;
  }

  end(): SseMessage[] {
    const out: SseMessage[] = [];
    if (this.buffer.length > 0) {
      // A trailing CR is a complete terminator at EOF; adding LF also flushes
      // any final line that was not terminated.
      this.buffer += "\n";
      this.drain(out);
    }
    this.dispatch(out);
    return out;
  }

  private drain(out: SseMessage[]): void {
    let start = 0;
    let i = 0;

    while (i < this.buffer.length) {
      const ch = this.buffer[i];
      if (ch === "\n") {
        this.processLine(this.buffer.slice(start, i), out);
        i += 1;
        start = i;
      } else if (ch === "\r") {
        // A CR at the very end may be the first half of a split CRLF.
        if (i + 1 >= this.buffer.length) break;
        this.processLine(this.buffer.slice(start, i), out);
        i += this.buffer[i + 1] === "\n" ? 2 : 1;
        start = i;
      } else {
        i += 1;
      }
    }

    this.buffer = this.buffer.slice(start);
  }

  private processLine(line: string, out: SseMessage[]): void {
    if (line === "") {
      this.dispatch(out);
      return;
    }
    if (line.startsWith(":")) return;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    switch (field) {
      case "event":
        this.eventName = value;
        break;
      case "data":
        this.dataLines.push(value);
        break;
      case "id":
        if (!value.includes("\0")) this.lastEventId = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.retry = Number(value);
        break;
      default:
        break;
    }
  }

  private dispatch(out: SseMessage[]): void {
    if (this.dataLines.length > 0) {
      out.push({
        event: this.eventName || "message",
        data: this.dataLines.join("\n"),
        id: this.lastEventId,
        retry: this.retry,
      });
    }
    this.eventName = "";
    this.dataLines = [];
    this.retry = undefined;
  }
}

/**
 * Reads a byte stream through a streaming TextDecoder into an SseParser.
 * Safe for multi-byte characters split across chunks.
 */
export async function readSseBody(
  body: ReadableStream<Uint8Array>,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();

  try {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const text = decoder.decode(value, { stream: true });
        for (const message of parser.feed(text)) onMessage(message);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      for (const message of parser.feed(tail)) onMessage(message);
    }
    for (const message of parser.end()) onMessage(message);
  } finally {
    reader.releaseLock();
  }
}
