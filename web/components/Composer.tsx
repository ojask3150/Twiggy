"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUpIcon } from "@/components/Icons";
import { QuickReplies } from "@/components/QuickReplies";
import { VoiceControls } from "@/components/VoiceControls";
import { MAX_MESSAGE_CHARS } from "@/lib/constants";
import type { QuickReply } from "@/lib/quickReplies";

interface ComposerProps {
  disabled: boolean;
  onSend: (text: string) => void;
  pendingConfirmation?: boolean;
  isStreaming?: boolean;
  replyToSpeak?: { id: string; text: string } | null;
  initialValue?: string | null;
  quickReplies?: QuickReply[];
}

export function Composer({
  disabled,
  onSend,
  pendingConfirmation = false,
  isStreaming = disabled,
  replyToSpeak = null,
  initialValue = null,
  quickReplies = [],
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const valueRef = useRef("");
  const [value, setValue] = useState("");

  useEffect(() => {
    if (initialValue && !valueRef.current.trim()) {
      valueRef.current = initialValue;
      setValue(initialValue);
      const timer = window.setTimeout(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(el.value.length, el.value.length);
        } catch {
          // Ignore selection API limitations.
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [initialValue]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  function setText(next: string) {
    valueRef.current = next;
    setValue(next);
  }

  const getVoiceValue = useCallback(() => valueRef.current, []);
  const setVoiceValue = useCallback((next: string) => {
    valueRef.current = next;
    setValue(next);
  }, []);
  const focusComposer = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    try {
      el.setSelectionRange(el.value.length, el.value.length);
    } catch {
      // Some browsers reject selection APIs on disabled/readonly fields.
    }
  }, []);
  const autoSendVoice = useCallback(
    (text: string) => {
      if (disabled) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      onSend(trimmed);
      valueRef.current = "";
      setValue("");
    },
    [disabled, onSend],
  );

  function submit() {
    if (disabled) return;
    const text = valueRef.current.trim();
    if (!text) return;
    onSend(text);
    setText("");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <div className="composer-wrap">
      {value.trim().length === 0 ? (
        <QuickReplies
          replies={quickReplies}
          disabled={disabled}
          onSend={(message) => {
            if (disabled) return;
            valueRef.current = "";
            setValue("");
            onSend(message);
          }}
        />
      ) : null}
      <form
        className="composer"
        onSubmit={handleSubmit}
        data-hint={disabled ? undefined : "Enter to send · Shift + Enter for a new line"}
      >
        <label htmlFor="composer-input" className="sr-only">
          Message Genie
        </label>
        <textarea
          ref={textareaRef}
          id="composer-input"
          name="message"
          className="composer-input"
          placeholder={disabled ? "Genie is replying..." : "Say what you feel like..."}
          value={value}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          maxLength={MAX_MESSAGE_CHARS}
          disabled={disabled}
          autoComplete="off"
          title={disabled ? "Genie is replying..." : "Enter to send · Shift + Enter for a new line"}
          aria-describedby="composer-keyboard-hint"
        />
        <VoiceControls
          disabled={disabled}
          pendingConfirmation={pendingConfirmation}
          isStreaming={isStreaming}
          getValue={getVoiceValue}
          setValue={setVoiceValue}
          onAutoSend={autoSendVoice}
          onFocusComposer={focusComposer}
          replyToSpeak={replyToSpeak}
        />
        <button
          type="submit"
          className="send-btn"
          aria-label="Send message"
          disabled={disabled || value.trim().length === 0}
        >
          <ArrowUpIcon width={22} height={22} />
        </button>
      </form>
      <span id="composer-keyboard-hint" className="sr-only">
        Enter to send, Shift plus Enter for a new line.
      </span>
      {value.length > 1800 ? (
        <div className="composer-meta">
          <span className="char-count">
            {value.length} / {MAX_MESSAGE_CHARS}
          </span>
        </div>
      ) : null}
    </div>
  );
}
