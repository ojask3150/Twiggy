"use client";

import { ShieldIcon } from "@/components/Icons";
import type { SafetyLogEntry } from "@/lib/safety";

export function SafetyToast({
  entry,
  onDismiss,
}: {
  entry: SafetyLogEntry | null;
  onDismiss: () => void;
}) {
  if (!entry) return null;
  return (
    <div className="safety-toast" role="status" aria-live="polite">
      <span className="safety-toast-icon" aria-hidden="true">
        <ShieldIcon width={20} height={20} />
      </span>
      <div className="safety-toast-copy">
        <strong>{entry.title}</strong>
        <span>{entry.detail}</span>
      </div>
      <button
        type="button"
        className="safety-toast-close"
        onClick={onDismiss}
        aria-label="Dismiss safety notice"
      >
        ×
      </button>
    </div>
  );
}
