import { errorFromResponse, isAbortError, ApiError } from "./api";
import { getApiBaseUrl, MISSING_API_MESSAGE } from "./config";
import { readSseBody } from "./sse";
import type { AgentEvent } from "./types";

export function parseAgentEvent(message: { event: string; data: string }): AgentEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message.data);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  const type =
    typeof record.type === "string" && record.type
      ? record.type
      : message.event && message.event !== "message"
        ? message.event
        : null;
  if (!type) return null;

  return { ...record, type } as AgentEvent;
}

async function consumeStream(
  response: Response,
  onOpen: (() => void) | undefined,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  onOpen?.();
  if (!response.body) {
    throw new ApiError("STREAM_ERROR", "The server did not return a stream.", response.status);
  }
  await readSseBody(
    response.body,
    (message) => {
      const event = parseAgentEvent(message);
      if (event) onEvent(event);
    },
    signal,
  );
}

export interface ChatStreamArgs {
  token: string;
  sessionId: string;
  message: string;
  signal?: AbortSignal;
  onOpen?: () => void;
  onEvent: (event: AgentEvent) => void;
}

/** Sends a chat turn and consumes the SSE response with fetch + ReadableStream. */
export async function streamChat(args: ChatStreamArgs): Promise<void> {
  const base = getApiBaseUrl();
  if (!base) throw new ApiError("CONFIG_ERROR", MISSING_API_MESSAGE, 0);

  let response: Response;
  try {
    response = await fetch(`${base}/api/agent/chat`, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.token}`,
      },
      body: JSON.stringify({ message: args.message, session_id: args.sessionId }),
      signal: args.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError("NETWORK_ERROR", "Could not reach the server. It may be waking up.", 0);
  }

  if (!response.ok) throw await errorFromResponse(response);
  await consumeStream(response, args.onOpen, args.onEvent, args.signal);
}

export interface ReconnectStreamArgs {
  token: string;
  sessionId: string;
  lastEventId: number;
  signal?: AbortSignal;
  onOpen?: () => void;
  onEvent: (event: AgentEvent) => void;
}

export function buildReconnectUrl(baseUrl: string, sessionId: string, lastEventId: number): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  const params = new URLSearchParams({
    session_id: sessionId,
    last_event_id: String(Math.max(0, Math.floor(lastEventId))),
  });
  return `${base}/api/agent/stream?${params.toString()}`;
}

/** Reconnects to the session event log, replaying events after lastEventId. */
export async function reconnectStream(args: ReconnectStreamArgs): Promise<void> {
  const base = getApiBaseUrl();
  if (!base) throw new ApiError("CONFIG_ERROR", MISSING_API_MESSAGE, 0);

  const cursor = String(Math.max(0, Math.floor(args.lastEventId)));

  let response: Response;
  try {
    response = await fetch(buildReconnectUrl(base, args.sessionId, args.lastEventId), {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${args.token}`,
        "Last-Event-ID": cursor,
      },
      signal: args.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError("NETWORK_ERROR", "Could not reach the server. It may be waking up.", 0);
  }

  if (!response.ok) throw await errorFromResponse(response);
  await consumeStream(response, args.onOpen, args.onEvent, args.signal);
}
