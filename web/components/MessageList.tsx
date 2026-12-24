"use client";

import { useEffect, useRef } from "react";
import { ConfirmationCard } from "@/components/ConfirmationCard";
import { Markdown } from "@/components/Markdown";
import { OrderTrackerCard } from "@/components/OrderTrackerCard";
import { ResultShelf } from "@/components/ResultShelf";
import { TracePanel } from "@/components/TracePanel";
import { SUGGESTIONS } from "@/lib/constants";
import type { ChatMessage } from "@/lib/types";

interface MessageListProps {
  messages: ChatMessage[];
  isStreaming: boolean;
  slow: boolean;
  city?: string | null;
  onSuggestion: (text: string) => void;
  onRetry: () => void;
  onSendMessage: (text: string) => void;
  onConfirmResponse: (text: "yes" | "no", cardId: string) => void;
}

export function MessageList({
  messages,
  isStreaming,
  slow,
  city = null,
  onSuggestion,
  onRetry,
  onSendMessage,
  onConfirmResponse,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, slow]);

  return (
    <div className="messages" ref={scrollRef} role="region" aria-label="Conversation with Genie">
      {messages.length === 0 ? (
        <div className="empty-state">
          <span className="empty-mark" aria-hidden="true">
            g
          </span>
          <p className="empty-title">Tell Genie what sounds good.</p>
          <p className="empty-copy">
            A mood, a dish, a budget, or a cuisine — bolo, Genie will check what is safe for you
            before suggesting anything.
          </p>
          <div className="suggestions" aria-label="Try asking">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="suggestion"
                onClick={() => onSuggestion(suggestion)}
              >
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      ) : (
        messages.map((message, index) => {
          const isLast = index === messages.length - 1;
          if (message.role === "user") {
            return (
              <div className="message user" key={message.id}>
                <div className="bubble">{message.content}</div>
              </div>
            );
          }

          const isError = message.status === "error";
          const isPending = message.status === "streaming" && message.content.length === 0;
          const hasRich = Boolean(
            message.results ||
              message.confirmation ||
              message.order ||
              (message.trace && message.trace.length > 0),
          );
          const pendingLabel = slow
            ? "Waking up the server — first reply can take a minute."
            : (message.activity ?? "Genie is thinking");

          return (
            <div
              className={`message assistant${hasRich ? " has-rich" : ""}`}
              key={message.id}
            >
              <div className="message-meta">
                <span className="assistant-dot" aria-hidden="true">
                  g
                </span>
                <span>Genie</span>
              </div>

              {isPending ? (
                <div className="bubble bubble-pending" role="status">
                  <span className="typing" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="typing-label">{pendingLabel}</span>
                </div>
              ) : isError ? (
                <>
                  <div
                    className="bubble bubble-error"
                    role="alert"
                    data-error-code={message.errorCode}
                  >
                    {message.error || "Genie hit a snag. Please try again."}
                  </div>
                  {isLast && !isStreaming ? (
                    <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>
                      Try again
                    </button>
                  ) : null}
                </>
              ) : message.content ? (
                <div className="bubble bubble-md">
                  <Markdown content={message.content} caret={message.status === "streaming"} />
                </div>
              ) : null}

              {message.results ? (
                <ResultShelf
                  results={message.results}
                  disabled={isStreaming}
                  onSendMessage={onSendMessage}
                />
              ) : null}

              {message.confirmation ? (
                <ConfirmationCard
                  confirmation={message.confirmation}
                  disabled={isStreaming}
                  onRespond={onConfirmResponse}
                />
              ) : null}

              {message.order ? (
                <OrderTrackerCard
                  order={message.order}
                  disabled={isStreaming}
                  onTrack={onSendMessage}
                  city={city}
                />
              ) : null}

              {message.trace && message.trace.length > 0 ? (
                <TracePanel trace={message.trace} />
              ) : null}
            </div>
          );
        })
      )}
    </div>
  );
}
