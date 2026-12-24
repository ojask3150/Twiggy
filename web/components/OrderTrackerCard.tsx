"use client";

import type { CSSProperties } from "react";
import { CheckIcon } from "@/components/Icons";
import { CITY_COORDS } from "@/lib/constants";
import { formatInr } from "@/lib/format";
import type { City } from "@/lib/types";
import { progressForOrderStatus } from "@/lib/graph";
import { ORDER_STATUS_LABELS, ORDER_STEPS } from "@/lib/sessionReducer";
import type { OrderTrackerState } from "@/lib/types";
import { useReduceEffects } from "@/lib/useReduceEffects";

interface OrderTrackerCardProps {
  order: OrderTrackerState;
  disabled?: boolean;
  onTrack?: (message: string) => void;
  city?: string | null;
}

const ROUTE_START = { x: 42, y: 88 };
const ROUTE_CONTROL = { x: 160, y: 4 };
const ROUTE_END = { x: 282, y: 54 };
const CONFETTI_COLORS = ["#c8ff1a", "#ff4b1f", "#ff8fc7", "#1de0c2", "#ffe600", "#1f3bff"];

function pointOnRoute(t: number): { x: number; y: number } {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return {
    x:
      inv * inv * ROUTE_START.x +
      2 * inv * clamped * ROUTE_CONTROL.x +
      clamped * clamped * ROUTE_END.x,
    y:
      inv * inv * ROUTE_START.y +
      2 * inv * clamped * ROUTE_CONTROL.y +
      clamped * clamped * ROUTE_END.y,
  };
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

export function OrderTrackerCard({
  order,
  disabled = false,
  onTrack,
  city = null,
}: OrderTrackerCardProps) {
  const { reduced } = useReduceEffects();
  const status = order.status;
  const reached = new Map(order.timeline.map((entry) => [entry.status, entry.at]));
  const timeline =
    status === "CANCELLED"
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
  const etaLabel = status === "DELIVERED" || status === "CANCELLED" ? "Status" : "ETA remaining";
  const isActive = Boolean(status && status !== "DELIVERED" && status !== "CANCELLED");
  const cityKey = (city && city in CITY_COORDS ? city : "Bengaluru") as City;
  const coords = CITY_COORDS[cityKey];
  const progress = progressForOrderStatus(status);
  const marker = pointOnRoute(progress);
  const showConfetti = status === "DELIVERED" && !reduced;
  const routeEta =
    status === "DELIVERED"
      ? "Delivered"
      : status === "CANCELLED"
        ? "Cancelled"
        : order.eta_remaining_minutes != null
          ? `ETA ${order.eta_remaining_minutes} min`
          : "";

  return (
    <section
      className={`tracker-card${status === "CANCELLED" ? " is-cancelled" : ""}${
        status === "DELIVERED" ? " is-delivered" : ""
      }${reduced ? " is-reduced" : ""}`}
      aria-labelledby={`tracker-title-${order.order_id}`}
      data-order-id={order.order_id}
      data-order-status={status ?? "UNKNOWN"}
    >
      {showConfetti ? (
        <div className="tracker-confetti" aria-hidden="true">
          {Array.from({ length: 16 }).map((_, index) => {
            const style = {
              "--dx": `${((index % 2 === 0 ? 1 : -1) * (40 + index * 7))}px`,
              "--dy": `${-24 - (index % 5) * 16}px`,
              "--rot": `${(index * 73) % 360}deg`,
              "--delay": `${(index % 4) * 40}ms`,
              "--confetti": CONFETTI_COLORS[index % CONFETTI_COLORS.length],
            } as CSSProperties;
            return <span key={index} className="tracker-confetti-piece" style={style} />;
          })}
        </div>
      ) : null}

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

      {status ? (
        <div className="tracker-route">
          <svg
            viewBox="0 0 320 120"
            role="img"
            aria-label={`Delivery route from the restaurant to you in ${cityKey}, default location ${coords.lat.toFixed(3)}, ${coords.lng.toFixed(3)}`}
          >
            <path
              className="tracker-route-line"
              d={`M ${ROUTE_START.x} ${ROUTE_START.y} Q ${ROUTE_CONTROL.x} ${ROUTE_CONTROL.y} ${ROUTE_END.x} ${ROUTE_END.y}`}
            />
            <path
              className="tracker-route-progress"
              d={`M ${ROUTE_START.x} ${ROUTE_START.y} Q ${ROUTE_CONTROL.x} ${ROUTE_CONTROL.y} ${ROUTE_END.x} ${ROUTE_END.y}`}
              pathLength={1}
              style={{ strokeDasharray: 1, strokeDashoffset: 1 - progress }}
            />
            <circle className="tracker-route-point" cx={ROUTE_START.x} cy={ROUTE_START.y} r="6" />
            <circle className="tracker-route-point is-home" cx={ROUTE_END.x} cy={ROUTE_END.y} r="6" />
            <text className="tracker-route-label" x={ROUTE_START.x - 6} y={ROUTE_START.y + 20}>
              Kitchen
            </text>
            <text className="tracker-route-label" x={ROUTE_END.x} y={ROUTE_END.y + 20} textAnchor="end">
              You · {cityKey}
            </text>
            <text className="tracker-route-coords" x="310" y="112" textAnchor="end">
              {coords.lat.toFixed(2)}, {coords.lng.toFixed(2)}
            </text>
            {routeEta ? (
              <text className="tracker-route-eta" x="306" y="20" textAnchor="end">
                {routeEta}
              </text>
            ) : null}
            <g
              className="tracker-route-marker"
              style={{ transform: `translate(${marker.x}px, ${marker.y}px)` }}
            >
              <circle className="tracker-marker-halo" r="13" />
              <circle className="tracker-marker-dot" r="7" />
              <circle className="tracker-marker-core" r="2.5" />
            </g>
          </svg>
        </div>
      ) : null}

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
