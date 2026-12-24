import { describe, expect, it } from "vitest";
import { readSseBody, SseParser } from "../lib/sse";

describe("SseParser", () => {
  it("parses one event split across single-character chunks", () => {
    const parser = new SseParser();
    const raw = 'event: token\ndata: {"type":"token","delta":"Here are "}\n\n';
    const messages = [];
    for (const char of raw) messages.push(...parser.feed(char));

    expect(messages).toEqual([
      {
        event: "token",
        data: '{"type":"token","delta":"Here are "}',
        id: undefined,
        retry: undefined,
      },
    ]);
  });

  it("joins multi-line data with newlines and skips comments", () => {
    const parser = new SseParser();
    const messages = parser.feed(
      [
        ": keep-alive",
        "event: message",
        "id: 7",
        'data: {"line":1,',
        'data: "line":2}',
        "",
        "",
      ].join("\n"),
    );

    expect(messages).toHaveLength(1);
    expect(messages[0].event).toBe("message");
    expect(messages[0].data).toBe('{"line":1,\n"line":2}');
    expect(messages[0].id).toBe("7");
  });

  it("handles CRLF split across chunks and multiple events per chunk", () => {
    const parser = new SseParser();
    const first = parser.feed('event: token\r\ndata: {"delta":"a"}\r');
    const second = parser.feed('\n\r\nevent: token\r\ndata: {"delta":"b"}\r\n\r\n');

    expect(first).toEqual([]);
    expect(second.map((message) => message.data)).toEqual([
      '{"delta":"a"}',
      '{"delta":"b"}',
    ]);
  });

  it("strips a leading BOM and uses the default event name", () => {
    const parser = new SseParser();
    const messages = parser.feed("\uFEFFdata: hello\n\n");
    expect(messages).toEqual([
      { event: "message", data: "hello", id: undefined, retry: undefined },
    ]);
  });

  it("flushes a final event on end() when the blank line is missing", () => {
    const parser = new SseParser();
    expect(parser.feed('event: token\ndata: {"done":true}')).toEqual([]);
    expect(parser.end()).toEqual([
      {
        event: "token",
        data: '{"done":true}',
        id: undefined,
        retry: undefined,
      },
    ]);
  });

  it("keeps the reconnect cursor across events and ignores malformed id fields", () => {
    const parser = new SseParser();
    expect(parser.reconnectCursor).toBeUndefined();
    expect(parser.cursorId).toBeUndefined();

    const first = parser.feed('id: 12\nevent: order_update\ndata: {"seq":12}\n\n');
    expect(first[0].id).toBe("12");
    expect(parser.reconnectCursor).toBe("12");
    expect(parser.cursorId).toBe("12");

    // An event without an id must not clear the SSE Last-Event-ID cursor.
    parser.feed('event: order_update\ndata: {"seq":13}\n\n');
    expect(parser.reconnectCursor).toBe("12");

    // Per the SSE spec, ids containing NUL are ignored.
    parser.feed('id: bad\u0000id\ndata: {"seq":14}\n\n');
    expect(parser.reconnectCursor).toBe("12");

    parser.feed('id: 15\ndata: {"seq":15}\n\n');
    expect(parser.reconnectCursor).toBe("15");
  });
});

describe("readSseBody", () => {
  it("decodes UTF-8 and CRLF split across byte chunks", async () => {
    const bytes = new TextEncoder().encode(
      'event: token\r\ndata: {"delta":"₹280"}\r\n\r\nevent: token\r\ndata: {"done":true}\r\n\r\n',
    );

    const rupeeIndex = bytes.indexOf(0xe2);
    const crIndex = bytes.indexOf(0x0d);
    const cuts = [rupeeIndex + 1, crIndex + 1].sort((a, b) => a - b);
    const chunks: Uint8Array[] = [];
    let start = 0;
    for (const cut of cuts) {
      chunks.push(bytes.slice(start, cut));
      start = cut;
    }
    chunks.push(bytes.slice(start));

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });

    const messages: Array<{ event: string; data: string }> = [];
    await readSseBody(stream, (message) => messages.push(message));

    expect(messages.map((message) => message.event)).toEqual(["token", "token"]);
    expect(JSON.parse(messages[0].data).delta).toBe("₹280");
    expect(JSON.parse(messages[1].data).done).toBe(true);
  });
});
