"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { AuthForm } from "@/components/AuthForm";
import { GuestForm } from "@/components/GuestForm";
import { intentLabel, type DiscoveryIntent, type GuestPrefs } from "@/lib/intent";

export type EntryTab = "guest" | "login" | "signup";

const TABS: ReadonlyArray<{ id: EntryTab; label: string }> = [
  { id: "guest", label: "Guest" },
  { id: "login", label: "Log in" },
  { id: "signup", label: "Sign up" },
];

interface OnboardingSheetProps {
  open: boolean;
  tab: EntryTab;
  onTabChange: (tab: EntryTab) => void;
  onClose: () => void;
  onSuccess: (token: string) => void;
  selectedIntent: DiscoveryIntent | null;
  expired?: boolean;
  guestPrefs?: GuestPrefs | null;
}

export function OnboardingSheet({
  open,
  tab,
  onTabChange,
  onClose,
  onSuccess,
  selectedIntent,
  expired = false,
  guestPrefs = null,
}: OnboardingSheetProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>(`#sheet-tab-${tab}`)?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      restoreFocusRef.current?.focus?.();
    };
    // Only re-run when the sheet opens/closes; tab changes are focused locally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const order = TABS.map((item) => item.id);
    const current = order.indexOf(tab);
    let next = current;
    if (event.key === "ArrowRight") next = (current + 1) % order.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + order.length) % order.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = order.length - 1;
    else return;
    event.preventDefault();
    onTabChange(order[next]);
    document.getElementById(`sheet-tab-${order[next]}`)?.focus();
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    if (!nodes || nodes.length === 0) return;
    const focusable = Array.from(nodes).filter((el) => el.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="sheet-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="onboarding-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="onboarding-sheet-head">
          <div>
            <p className="eyebrow">Set your table</p>
            <h2 id="onboarding-title">
              {selectedIntent ? `Starting with ${intentLabel(selectedIntent)}` : "How do you want to start?"}
            </h2>
            <p className="onboarding-sheet-copy">
              {selectedIntent
                ? "Your pick is saved. Set your preferences and we'll open Home with it applied."
                : "Guest mode works instantly. Log in or sign up if you want your table saved."}
            </p>
          </div>
          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="Close onboarding"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        {expired ? (
          <div className="form-notice" role="status">
            Your previous table session ended. Set a fresh one below.
          </div>
        ) : null}

        <div
          className="segmented sheet-tabs"
          role="tablist"
          aria-label="How to start"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                id={`sheet-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="sheet-tabpanel"
                tabIndex={active ? 0 : -1}
                className={`segmented-item${active ? " is-active" : ""}`}
                onClick={() => onTabChange(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div
          id="sheet-tabpanel"
          role="tabpanel"
          aria-labelledby={`sheet-tab-${tab}`}
          className="sheet-panel"
        >
          {tab === "guest" ? (
            <GuestForm onSuccess={onSuccess} initial={guestPrefs} />
          ) : (
            <AuthForm key={tab} mode={tab} onSuccess={onSuccess} />
          )}
        </div>
      </div>
    </div>
  );
}
