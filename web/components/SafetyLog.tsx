"use client";

import Link from "next/link";
import { ShieldIcon } from "@/components/Icons";
import type { SafetyLogEntry } from "@/lib/safety";

export function SafetyLog({ entries }: { entries: SafetyLogEntry[] }) {
  return (
    <section className="side-card safety-log-card" aria-labelledby="safety-log-title">
      <div className="safety-log-head">
        <div>
          <p className="eyebrow">Guardrails</p>
          <h2 id="safety-log-title">Safety log</h2>
        </div>
        <span className="safety-log-count" aria-label={`${entries.length} safety blocks`}>
          {entries.length}
        </span>
      </div>
      {entries.length === 0 ? (
        <p className="safety-log-empty">
          No blocks yet.{" "}
          <Link href="/how-it-works" className="safety-log-link">
            See the safety layers
          </Link>
        </p>
      ) : (
        <ol className="safety-log-list">
          {entries.slice(0, 5).map((entry) => (
            <li key={entry.id} className="safety-log-item">
              <span className="safety-log-icon" aria-hidden="true">
                <ShieldIcon width={14} height={14} />
              </span>
              <span className="safety-log-copy">
                <strong>{entry.title}</strong>
                <span>{entry.detail}</span>
              </span>
              <time className="safety-log-time">
                {new Date(entry.at).toLocaleTimeString("en-IN", {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            </li>
          ))}
        </ol>
      )}
      <Link href="/how-it-works" className="safety-log-footer-link">
        How Genie stays safe →
      </Link>
    </section>
  );
}
