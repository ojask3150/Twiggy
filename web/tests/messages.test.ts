import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { friendlyAgentError, friendlyError } from "../lib/messages";
import { createSessionState, sessionReducer } from "../lib/sessionReducer";
import type { SessionSnapshot } from "../lib/types";

const QUOTA = "Genie is resting, daily limit reached";
const UNAVAILABLE = "Genie is having trouble right now. Please try again shortly.";

describe("provider quota and unavailable copy", () => {
  it("maps safe provider codes to the backend friendly messages", () => {
    expect(friendlyAgentError("provider_quota_exhausted")).toBe(QUOTA);
    expect(friendlyAgentError("provider_unavailable")).toBe(UNAVAILABLE);
  });

  it("maps a 429 provider_quota_exhausted response to the quota message, not kitchen-busy or unreachable", () => {
    const error = new ApiError("provider_quota_exhausted", QUOTA, 429);
    const message = friendlyError(error, "fallback");
    expect(message).toBe(QUOTA);
    expect(message).not.toMatch(/kitchen is busy|could not be reached|fallback/i);

    const rateLimited = new ApiError("RATE_LIMITED", "Too many concurrent agent streams", 429);
    expect(friendlyError(rateLimited, "fallback")).toMatch(/kitchen is busy/i);
  });

  it("shows friendly copy for SSE quota and provider_unavailable errors without raw text", () => {
    for (const [code, expected] of [
      ["provider_quota_exhausted", QUOTA],
      ["provider_unavailable", UNAVAILABLE],
    ] as const) {
      let state = sessionReducer(createSessionState({ session_id: "s1" } as SessionSnapshot), {
        type: "startTurn",
        userText: "order dosa",
        userId: "u1",
        assistantId: "a1",
      });
      state = sessionReducer(state, {
        type: "event",
        assistantId: "a1",
        event: {
          type: "error",
          seq: 1,
          code,
          message: "raw provider body with 429 stack trace",
        },
      });
      state = sessionReducer(state, {
        type: "event",
        assistantId: "a1",
        event: {
          type: "token",
          seq: 2,
          delta: "Sorry, I'm having trouble reaching the assistant service right now.",
        },
      });
      state = sessionReducer(state, {
        type: "finalize",
        assistantId: "a1",
        providerErrorCode: code,
      });
      const assistant = state.messages[1];
      expect(assistant.status).toBe("error");
      expect(assistant.error).toBe(expected);
      expect(assistant.errorCode).toBe(code);
      expect(assistant.content).toBe("");
      expect(assistant.error).not.toMatch(/raw provider|stack trace|reaching the assistant/i);
    }
  });
});
