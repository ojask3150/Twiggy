"use client";

import type { QuickReply } from "@/lib/quickReplies";

interface QuickRepliesProps {
  replies: QuickReply[];
  disabled?: boolean;
  onSend: (message: string) => void;
}

export function QuickReplies({ replies, disabled = false, onSend }: QuickRepliesProps) {
  if (replies.length === 0) return null;
  return (
    <div className="quick-replies" role="group" aria-label="Quick replies">
      {replies.map((reply) => (
        <button
          key={reply.id}
          type="button"
          className={`quick-reply${reply.tone === "primary" ? " is-primary" : ""}`}
          onClick={() => onSend(reply.message)}
          disabled={disabled}
        >
          {reply.label}
        </button>
      ))}
    </div>
  );
}
