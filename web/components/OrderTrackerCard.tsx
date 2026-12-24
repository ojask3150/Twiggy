import { CheckIcon } from "@/components/Icons";
import { formatInr } from "@/lib/format";
import { ORDER_STATUS_LABELS, ORDER_STEPS } from "@/lib/sessionReducer";
import type { OrderTrackerState } from "@/lib/types";

interface OrderTrackerCardProps {
  order: OrderTrackerState;
  disabled?: boolean;
  onTrack?: (message: string) => void;
}

function formatTime(iso?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return null;
  }
}

function headline(order: OrderTrackerState): string {
  switch (order.status) {
    case "PLACED":
      return "Order placed";
    case "ACCEPTED":
      return "Restaurant accepted";
    case "PREPARING":
      return "Preparing your food";
    case "OUT_FOR_DELIVERY":
      return "On the way";
    case "DELIVERED":
      return "Delivered — enjoy!";
    case "CANCELLED":
      return "Order cancelled";
    default:
      return "Find your last order";
  }
}

function trackMessage(order: OrderTrackerState): string {
  return `Track my order ${order.order_id}`;
}

export function OrderTrackerCard({ order, disabled = false, onTrack }: OrderTrackerCardProps) {
  const status = order.status;
  const reached = new Map(order.timeline.map((entry) => [entry.status, entry.at]));
  const timeline = status === "CANCELLED"
    ? [
        ...ORDER_STEPS.filter((step) => reached.has(step)).map((step) => ({ step, cancelled: false })),
        { step: "CANCELLED" as const, cancelled: true },
      ]
    : ORDER_STEPS.map((step) => ({ step, cancelled: false }));

  const currentIndex = status && status !== "CANCELLED" ? ORDER_STEPS.indexOf(status) : -1;
  const needsTrack = Boolean(order.needsTrack) || !status;
  const etaValue =
    status === "DELIVERED"
      ? "Delivered"
      : status === "CANCELLED"
        ? "—"
        : order.eta_remaining_minutes != null
          ? `${order.eta_remaining_minutes} min`
          : "—";
  const etaLabel =
    status === "DELIVERED" || status === "CANCELLED" ? "Status" : "ETA remaining";
  const isActive = Boolean(status && status !== "DELIVERED" && status !== "CANCELLED");

  return (
    <section
      className={`tracker-card${status === "CANCELLED" ? " is-cancelled" : ""}${
        status === "DELIVERED" ? " is-delivered" : ""
      }`}
      aria-labelledby={`tracker-title-${order.order_id}`}
      data-order-id={order.order_id}
      data-order-status={status ?? "UNKNOWN"}
    >
      <div className="tracker-head">
        <div>
          <p className="eyebrow">{needsTrack ? "Last order" : isActive ? "Live order" : "Order summary"}</p>
          <h2 id={`tracker-title-${order.order_id}`}>{headline(order)}</h2>
          <p className="tracker-order-id">Order {order.order_id}</p>
        </div>
        <div className="tracker-head-side">
          {status ? (
            <span className="tracker-status-pill">{ORDER_STATUS_LABELS[status]}</span>
          ) : (
            <span className="tracker-status-pill tracker-status-muted">Status unknown</span>
          )}
          {status && isActive ? (
            <span className={`tracker-cancel-pill${order.cancellable ? " is-open" : ""}`}>
              {order.cancellable ? "Cancellable now" : "Can't cancel now"}
            </span>
          ) : null}
        </div>
      </div>

      <div className="tracker-facts">
        <div className="tracker-fact tracker-fact-eta">
          <span className="tracker-fact-label">{etaLabel}</span>
          <strong>{etaValue}</strong>
        </div>
        {order.total != null ? (
          <div className="tracker-fact">
            <span className="tracker-fact-label">Total</span>
            <strong>{formatInr(order.total)}</strong>
          </div>
        ) : null}
        {order.items.length > 0 ? (
          <div className="tracker-fact tracker-fact-items">
            <span className="tracker-fact-label">Items</span>
            <span className="tracker-items">
              {order.items.map((item) => `${item.qty} × ${item.name}`).join(" · ")}
            </span>
          </div>
        ) : null}
      </div>

      {needsTrack ? (
        <div className="tracker-resume" role="note">
          <p>
            Live updates paused after a server restart. Tap below and Genie will fetch this
            order&apos;s status again.
          </p>
          <button
            type="button"
            className="btn btn-primary btn-small tracker-track-btn"
            onClick={() => onTrack?.(trackMessage(order))}
            disabled={disabled}
          >
            Track my order
          </button>
        </div>
      ) : (
        <ol className="tracker-steps" aria-label="Order progress">
          {timeline.map(({ step, cancelled }) => {
            const stepIndex = ORDER_STEPS.indexOf(step);
            const at = reached.get(step);
            const done = cancelled
              ? true
              : status === "CANCELLED"
                ? reached.has(step)
                : currentIndex >= 0 && stepIndex < currentIndex;
            const current = cancelled ? status === "CANCELLED" : step === status;
            return (
              <li
                key={step}
                className={`tracker-step${done ? " is-done" : ""}${current ? " is-current" : ""}${
                  cancelled ? " is-cancelled" : ""
                }`}
                aria-current={current ? "step" : undefined}
              >
                <span className="tracker-step-dot" aria-hidden="true">
                  {done ? <CheckIcon width={12} height={12} /> : null}
                </span>
                <span className="tracker-step-copy">
                  <span className="tracker-step-label">{ORDER_STATUS_LABELS[step]}</span>
                  {at ? (
                    <span className="tracker-step-time">{formatTime(at)}</span>
                  ) : (
                    <span className="tracker-step-time">
                      {done ? "Done" : current ? "Now" : "Next"}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {!needsTrack && isActive && order.cancellable ? (
        <p className="tracker-note">
          Free to cancel while it is placed or accepted. Once cooking starts, it&apos;s locked in.
        </p>
      ) : null}

      {!needsTrack && onTrack ? (
        <div className="tracker-actions">
          <button
            type="button"
            className="btn btn-secondary btn-small"
            onClick={() => onTrack(trackMessage(order))}
            disabled={disabled}
          >
            Refresh status
          </button>
        </div>
      ) : null}
    </section>
  );
}
