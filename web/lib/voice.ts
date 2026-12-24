export type VoiceLang = "en-IN" | "hi-IN";
export const VOICE_LANGS: ReadonlyArray<VoiceLang> = ["en-IN", "hi-IN"];

export function otherVoiceLang(lang: VoiceLang): VoiceLang {
  return lang === "en-IN" ? "hi-IN" : "en-IN";
}

export function voiceLangLabel(lang: VoiceLang): string {
  return lang === "en-IN" ? "EN-IN" : "HI-IN";
}

export function voiceLangName(lang: VoiceLang): string {
  return lang === "en-IN" ? "English (India)" : "Hindi (India)";
}

export function hasSpeechRecognition(scope?: unknown): boolean {
  const target =
    scope !== undefined ? scope : typeof window !== "undefined" ? window : undefined;
  if (!target || typeof target !== "object") return false;
  const record = target as Record<string, unknown>;
  return Boolean(record.SpeechRecognition || record.webkitSpeechRecognition);
}

export type VoiceTranscriptAction = "ignore" | "composer" | "auto-send";

/**
 * Decides what a transcript should do. A pending preview/confirmation always
 * keeps the transcript in the composer for an explicit tap to send.
 */
export function voiceTranscriptAction(
  transcript: string,
  options: { isFinal: boolean; hasPendingConfirmation: boolean },
): VoiceTranscriptAction {
  const text = (transcript || "").trim();
  if (!text) return "ignore";
  if (!options.isFinal) return "composer";
  if (options.hasPendingConfirmation) return "composer";
  return "auto-send";
}

export function shouldAutoSendTranscript(
  transcript: string,
  hasPendingConfirmation: boolean,
): boolean {
  return (
    voiceTranscriptAction(transcript, {
      isFinal: true,
      hasPendingConfirmation,
    }) === "auto-send"
  );
}

export function voiceErrorMessage(code: string | undefined): string | null {
  switch (code) {
    case "aborted":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission was blocked. Allow mic access in your browser settings and try again.";
    case "no-speech":
      return "No speech heard. Tap the mic and try again.";
    case "audio-capture":
      return "No microphone found. Check your device and try again.";
    case "network":
      return "Speech recognition needs a network connection right now.";
    case "language-not-supported":
      return "That voice language isn't supported here.";
    default:
      return "Voice input hit a snag. Please try again.";
  }
}

export interface VoiceLike {
  lang: string;
  name?: string;
  default?: boolean;
}

/** Prefers an exact en-IN voice, then another English voice, then any voice. */
export function pickVoice<T extends VoiceLike>(
  voices: ReadonlyArray<T>,
  preferredLang = "en-IN",
): T | null {
  if (!voices || voices.length === 0) return null;
  const norm = (value: string) => value.trim().toLowerCase().replace(/_/g, "-");
  const wanted = norm(preferredLang);
  const exact = voices.filter((voice) => norm(voice.lang) === wanted);
  if (exact.length > 0) return exact.find((voice) => voice.default) ?? exact[0];
  const family = wanted.split("-")[0];
  const sameFamily = voices.filter((voice) => norm(voice.lang).startsWith(family));
  if (sameFamily.length > 0) return sameFamily.find((voice) => voice.default) ?? sameFamily[0];
  return voices.find((voice) => voice.default) ?? voices[0];
}

/** Plain reply text for speech: strips markdown decoration, never tool/card data. */
export function speechTextFromMarkdown(markdown: string): string {
  return (markdown || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~>#]+/g, " ")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
