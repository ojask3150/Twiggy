import { AlertCircleIcon, CheckIcon } from "@/components/Icons";
import { summarizeToolResult } from "@/lib/turnState";
import type { ToolTraceEntry } from "@/lib/types";

interface TracePanelProps {
  trace: ToolTraceEntry[];
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 2);
  } catch {
    return String(value);
  }
}

export function TracePanel({ trace }: TracePanelProps) {
  if (trace.length === 0) return null;
  const totalMs = trace.reduce((sum, entry) => sum + (entry.latencyMs ?? 0), 0);
  const hasRunning = trace.some((entry) => entry.status === "running");

  return (
    <details className="trace-panel">
      <summary className="trace-summary">
        <span className="trace-summary-title">Tool trace</span>
        <span className="trace-summary-meta">
          {trace.length} call{trace.length === 1 ? "" : "s"}
          {hasRunning ? " · running" : ` · ${totalMs} ms`}
        </span>
        <span className="trace-chevron" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </summary>

      <ol className="trace-list">
        {trace.map((entry) => (
          <li className="trace-item" key={entry.callId}>
            <div className="trace-item-head">
              <span className={`trace-status trace-status-${entry.status}`} aria-hidden="true">
                {entry.status === "done" ? (
                  <CheckIcon width={14} height={14} />
                ) : entry.status === "error" ? (
                  <AlertCircleIcon width={14} height={14} />
                ) : (
                  <span className="spinner" />
                )}
              </span>
              <code className="trace-tool">{entry.tool}</code>
              <span className="trace-latency">
                {entry.latencyMs != null ? `${entry.latencyMs} ms` : entry.status === "running" ? "running" : "—"}
              </span>
            </div>

            <p className={`trace-result${entry.status === "error" ? " is-error" : ""}`}>
              {summarizeToolResult(entry)}
            </p>

            {entry.arguments && Object.keys(entry.arguments).length > 0 ? (
              <details className="trace-raw">
                <summary>Arguments</summary>
                <pre>{pretty(entry.arguments)}</pre>
              </details>
            ) : null}

            {entry.result !== undefined && entry.result !== null ? (
              <details className="trace-raw">
                <summary>Raw result</summary>
                <pre>{pretty(entry.result)}</pre>
              </details>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  );
}
