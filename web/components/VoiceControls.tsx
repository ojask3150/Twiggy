"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SpeakerIcon, StopIcon } from "@/components/Icons";
import {
  hasSpeechRecognition,
  otherVoiceLang,
  pickVoice,
  speechTextFromMarkdown,
  voiceErrorMessage,
  voiceLangLabel,
  voiceLangName,
  voiceTranscriptAction,
  type VoiceLang,
} from "@/lib/voice";

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}
interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface VoiceControlsProps {
  disabled: boolean;
  pendingConfirmation: boolean;
  isStreaming: boolean;
  getValue: () => string;
  setValue: (text: string) => void;
  onAutoSend: (text: string) => void;
  onFocusComposer: () => void;
  replyToSpeak?: { id: string; text: string } | null;
}

function cancelBrowserSpeech(): void {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // Some browsers throw if speech sits is interrupted while idle.
  }
}

export function VoiceControls({
  disabled,
  pendingConfirmation,
  isStreaming,
  getValue,
  setValue,
  onAutoSend,
  onFocusComposer,
  replyToSpeak = null,
}: VoiceControlsProps) {
  const [recognitionSupported, setRecognitionSupported] = useState<boolean | null>(null);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState<VoiceLang>("en-IN");
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTimerRef = useRef<number | null>(null);
  const baseTextRef = useRef("");
  const pendingRef = useRef(pendingConfirmation);
  const disabledRef = useRef(disabled);
  const lastSpokenIdRef = useRef<string | null>(null);
  const getValueRef = useRef(getValue);
  const setValueRef = useRef(setValue);
  const onAutoSendRef = useRef(onAutoSend);
  const onFocusRef = useRef(onFocusComposer);
  const langRef = useRef(lang);

  pendingRef.current = pendingConfirmation;
  disabledRef.current = disabled;
  getValueRef.current = getValue;
  setValueRef.current = setValue;
  onAutoSendRef.current = onAutoSend;
  onFocusRef.current = onFocusComposer;
  langRef.current = lang;

  useEffect(() => {
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    setRecognitionSupported(hasSpeechRecognition(w));
    setTtsSupported(
      typeof window.speechSynthesis !== "undefined" &&
        typeof window.SpeechSynthesisUtterance !== "undefined",
    );
  }, []);

  const clearFinalTimer = useCallback(() => {
    if (finalTimerRef.current !== null) {
      window.clearTimeout(finalTimerRef.current);
      finalTimerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(
    (abort = false) => {
      clearFinalTimer();
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          if (abort) rec.abort();
          else rec.stop();
        } catch {
          // Ignore stop races after the browser ended recognition itself.
        }
      }
      setListening(false);
    },
    [clearFinalTimer],
  );

  useEffect(() => {
    if (!disabled) return;
    clearFinalTimer();
    if (recognitionRef.current) stopListening(true);
  }, [clearFinalTimer, disabled, stopListening]);

  useEffect(() => {
    if (pendingConfirmation) {
      clearFinalTimer();
    }
  }, [clearFinalTimer, pendingConfirmation]);

  useEffect(() => {
    if (isStreaming) {
      cancelBrowserSpeech();
      setSpeaking(false);
    }
  }, [isStreaming]);

  useEffect(() => {
    return () => {
      clearFinalTimer();
      cancelBrowserSpeech();
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          rec.abort();
        } catch {
          // Ignore cleanup races.
        }
      }
    };
  }, [clearFinalTimer]);

  useEffect(() => {
    if (!ttsSupported || !ttsEnabled) return;
    if (isStreaming || !replyToSpeak || !replyToSpeak.text.trim()) return;
    if (lastSpokenIdRef.current === replyToSpeak.id) return;
    const text = speechTextFromMarkdown(replyToSpeak.text);
    if (!text) return;
    lastSpokenIdRef.current = replyToSpeak.id;

    const synth = window.speechSynthesis;
    synth.cancel();
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = pickVoice(synth.getVoices(), "en-IN");
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang || "en-IN";
      } else {
        utterance.lang = "en-IN";
      }
      utterance.rate = 1.02;
      utterance.pitch = 1;
      utterance.onstart = () => setSpeaking(true);
      utterance.onend = () => setSpeaking(false);
      utterance.onerror = () => setSpeaking(false);
      synth.speak(utterance);
    } catch {
      setSpeaking(false);
      setStatus("Could not start reply speech in this browser.");
    }
  }, [isStreaming, replyToSpeak, ttsEnabled, ttsSupported]);

  function startListening() {
    if (disabledRef.current || listening) return;
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Recognition) return;

    clearFinalTimer();
    setStatus(null);
    let rec: SpeechRecognitionLike;
    try {
      rec = new Recognition();
    } catch {
      setStatus("Voice input couldn't start. Please try again.");
      return;
    }
    rec.lang = langRef.current;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    const base = getValueRef.current().trim();
    baseTextRef.current = base ? `${base} ` : "";
    let finalText = "";

    rec.onstart = () => setListening(true);
    rec.onresult = (event) => {
      clearFinalTimer();
      let interim = "";
      let newlyFinal = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? "";
        if (result?.isFinal) newlyFinal += text;
        else interim += text;
      }
      const combined = `${finalText} ${newlyFinal} ${interim}`.replace(/\s+/g, " ").trim();
      const full = `${baseTextRef.current}${combined}`.trim();
      setValueRef.current(full);

      if (newlyFinal.trim()) {
        finalText = `${finalText} ${newlyFinal}`.replace(/\s+/g, " ").trim();
        const finalFull = `${baseTextRef.current}${finalText}`.trim();
        const action = voiceTranscriptAction(finalFull, {
          isFinal: true,
          hasPendingConfirmation: pendingRef.current,
        });
        if (action === "auto-send") {
          finalTimerRef.current = window.setTimeout(() => {
            finalTimerRef.current = null;
            if (pendingRef.current || disabledRef.current) {
              onFocusRef.current();
              if (pendingRef.current) {
                setStatus("Preview is pending — review the transcript and tap send.");
              }
              return;
            }
            if (getValueRef.current().trim() === finalFull) {
              onAutoSendRef.current(finalFull);
            }
          }, 750);
        } else if (action === "composer") {
          onFocusRef.current();
          setStatus("Preview is pending — transcript is in the box. Tap send when ready.");
        }
      }
    };
    rec.onerror = (event) => {
      const message = voiceErrorMessage(event.error);
      if (message) setStatus(message);
      setListening(false);
    };
    rec.onend = () => {
      if (recognitionRef.current === rec) recognitionRef.current = null;
      setListening(false);
    };

    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setStatus("Voice input couldn't start. Please try again.");
    }
  }

  function toggleLanguage() {
    const next = otherVoiceLang(langRef.current);
    if (recognitionRef.current || listening) stopListening(true);
    setLang(next);
    setStatus(`Mic set to ${voiceLangName(next)}. Tap the mic to speak.`);
  }

  function toggleTts() {
    const next = !ttsEnabled;
    setTtsEnabled(next);
    if (!next) {
      cancelBrowserSpeech();
      setSpeaking(false);
      setStatus("Reply voice muted.");
    } else {
      setStatus("Genie will read new replies aloud.");
    }
  }

  function stopSpeaking() {
    cancelBrowserSpeech();
    setSpeaking(false);
  }

  if (recognitionSupported === null) return null;

  return (
    <div className={`voice-controls${listening ? " is-listening" : ""}${speaking ? " is-speaking" : ""}`} aria-label="Voice controls">
      {recognitionSupported ? (
        <div className="voice-group">
          <button
            type="button"
            className={`voice-btn voice-mic voice-orb-btn${listening ? " is-listening" : ""}`}
            onClick={() => (listening ? stopListening(false) : startListening())}
            disabled={disabled}
            aria-pressed={listening}
            aria-label={listening ? "Stop voice input" : "Start voice input"}
            title={listening ? "Stop listening" : `Speak in ${voiceLangName(lang)}`}
          >
            <span className="voice-orb" aria-hidden="true">
              <span className="voice-orb-core" />
            </span>
            <span>{listening ? "Listening..." : "Voice"}</span>
          </button>
          <button
            type="button"
            className="voice-btn voice-lang"
            onClick={toggleLanguage}
            aria-label={`Speech language ${voiceLangName(lang)}. Switch to ${voiceLangName(
              otherVoiceLang(lang),
            )}`}
            title="Toggle mic language: en-IN / hi-IN"
          >
            {voiceLangLabel(lang)}
          </button>
        </div>
      ) : (
        <span
          className="voice-unsupported"
          title="Voice input isn't supported in this browser. Try Chrome, Edge or Safari."
        >
          Voice input isn't supported in this browser
        </span>
      )}

      {ttsSupported ? (
        <div className="voice-group">
          <button
            type="button"
            className={`voice-btn voice-tts${ttsEnabled ? " is-on" : ""}`}
            onClick={toggleTts}
            aria-pressed={ttsEnabled}
            aria-label={ttsEnabled ? "Mute Genie replies" : "Read Genie replies aloud"}
            title={ttsEnabled ? "Mute reply voice" : "Read Genie's replies aloud (en-IN voice)"}
          >
            <SpeakerIcon width={16} height={16} />
            <span>{ttsEnabled ? "Replies on" : "Read replies"}</span>
          </button>
          {ttsEnabled ? (
            <button
              type="button"
              className="voice-btn voice-stop"
              onClick={stopSpeaking}
              disabled={!speaking}
              aria-label="Stop speaking"
              title="Stop speaking"
            >
              <StopIcon width={14} height={14} />
              <span>Stop</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {status ? (
        <span className="voice-status" role="status" aria-live="polite">
          {status}
        </span>
      ) : null}
    </div>
  );
}
