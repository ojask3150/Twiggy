import { describe, expect, it } from "vitest";
import {
  hasSpeechRecognition,
  otherVoiceLang,
  pickVoice,
  shouldAutoSendTranscript,
  speechTextFromMarkdown,
  voiceErrorMessage,
  voiceTranscriptAction,
} from "../lib/voice";

describe("voice transcript state logic", () => {
  it("never auto-sends while a preview/confirmation is pending", () => {
    expect(shouldAutoSendTranscript("order a dosa", false)).toBe(true);
    expect(shouldAutoSendTranscript("order a dosa", true)).toBe(false);
    expect(
      voiceTranscriptAction("order a dosa", { isFinal: true, hasPendingConfirmation: true }),
    ).toBe("composer");
  });

  it("keeps interim transcripts in the composer and ignores empty text", () => {
    expect(
      voiceTranscriptAction("order", { isFinal: false, hasPendingConfirmation: false }),
    ).toBe("composer");
    expect(
      voiceTranscriptAction("   ", { isFinal: true, hasPendingConfirmation: false }),
    ).toBe("ignore");
  });

  it("toggles between en-IN and hi-IN", () => {
    expect(otherVoiceLang("en-IN")).toBe("hi-IN");
    expect(otherVoiceLang("hi-IN")).toBe("en-IN");
  });

  it("maps permission and capture errors gracefully", () => {
    expect(voiceErrorMessage("not-allowed")).toMatch(/permission/i);
    expect(voiceErrorMessage("service-not-allowed")).toMatch(/permission/i);
    expect(voiceErrorMessage("audio-capture")).toMatch(/microphone/i);
    expect(voiceErrorMessage("aborted")).toBeNull();
  });

  it("detects SpeechRecognition presence", () => {
    expect(hasSpeechRecognition({})).toBe(false);
    expect(hasSpeechRecognition({ webkitSpeechRecognition: function Fake() {} })).toBe(true);
  });
});

describe("voice selection and speech text", () => {
  it("prefers an en-IN voice when available", () => {
    const voices = [
      { lang: "en-US", name: "US" },
      { lang: "en_IN", name: "India", default: true },
      { lang: "hi-IN", name: "Hindi" },
    ];
    expect(pickVoice(voices)?.name).toBe("India");
    expect(pickVoice([{ lang: "en-US", name: "US" }])?.name).toBe("US");
  });

  it("strips markdown decoration from spoken reply text", () => {
    expect(speechTextFromMarkdown("**Order placed!** See [details](/x).")).toBe(
      "Order placed! See details.",
    );
    expect(speechTextFromMarkdown("```\nraw\n```\n- item one")).toBe("item one");
  });
});
