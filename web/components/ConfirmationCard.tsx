import { DishImage } from "@/components/DishImage";
import { CheckIcon } from "@/components/Icons";
import { formatInr } from "@/lib/format";
import type { ConfirmationCardState } from "@/lib/types";

interface ConfirmationCardProps {
  confirmation: ConfirmationCardState;
  disabled?: boolean;
  onRespond: (text: "yes" | "no", cardId: string) => void;
}

export function ConfirmationCard({
  confirmation,
  disabled = false,
  onRespond,
}: ConfirmationCardProps) {
  const stage = confirmation.stage ?? "confirm";
  const isHighValueAck = stage === "high_value_ack";
  const isOverBudgetAck = stage === "over_budget_ack";
  const total = confirmation.total ?? 0;
  const items = confirmation.items ?? [];
  const restaurant = confirmation.restaurant;
  const resolved = Boolean(confirmation.resolved);
  const buttonsDisabled = disabled || resolved;

  const title = isHighValueAck
    ? "Confirm the high-value order"
    : isOverBudgetAck
      ? "Confirm the over-budget order"
      : "Confirm your order";
  const eyebrow = isHighValueAck
    ? "One more yes"
    : isOverBudgetAck
      ? "Over budget"
      : "Before you order";
  const yesLabel = isHighValueAck
    ? "Yes, confirm again"
    : isOverBudgetAck
      ? "Yes, go over budget"
      : "Yes, place order";
  const noLabel = isHighValueAck || isOverBudgetAck ? "No, cancel" : "No, not yet";

  return (
    <section
      className={`confirm-card${isHighValueAck || isOverBudgetAck ? " confirm-card-strong" : ""}`}
      aria-labelledby={`confirm-title-${confirmation.cardId}`}
      data-stage={stage}
    >
      <div className="confirm-head">
        <p className="eyebrow">{eyebrow}</p>
        <h2 id={`confirm-title-${confirmation.cardId}`}>{title}</h2>
        {restaurant?.name ? (
          <p className="confirm-restaurant">
            {restaurant.name}
            {restaurant.city ? ` · ${restaurant.city}` : ""}
          </p>
        ) : null}
      </div>

      {items.length > 0 ? (
        <ul className="confirm-items" aria-label="Order items">
          {items.map((item, index) => (
            <li className="confirm-item" key={`${item.dish_id ?? item.name}-${index}`}>
              <DishImage
                name={item.name}
                cuisine={restaurant?.cuisine}
                className="confirm-item-image"
              />
              <div className="confirm-item-copy">
                <span className="confirm-item-name">{item.name}</span>
                <span className="confirm-item-meta">
                  {item.qty} × {formatInr(item.price ?? 0)}
                </span>
              </div>
              <span className="confirm-item-total">
                {formatInr(item.line_total ?? (item.price ?? 0) * item.qty)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="confirm-summary">
        <div className="confirm-total">
          <span>Total</span>
          <strong>{formatInr(total)}</strong>
        </div>
        <div className="confirm-facts">
          <div className="confirm-fact">
            <span className="confirm-fact-label">ETA</span>
            <span className="confirm-fact-value">
              {confirmation.eta_minutes != null ? `${confirmation.eta_minutes} min` : "—"}
            </span>
          </div>
          <div className="confirm-fact confirm-fact-address">
            <span className="confirm-fact-label">Deliver to</span>
            <span className="confirm-fact-value">
              {confirmation.delivery_address || "Your saved address"}
            </span>
          </div>
        </div>
      </div>

      {isHighValueAck ? (
        <div className="confirm-warning" role="note">
          <strong>High-value order.</strong> This total is above ₹2,000. Genie needs one more
          explicit yes before placing it.
        </div>
      ) : isOverBudgetAck ? (
        <div className="confirm-warning" role="note">
          <strong>Over budget.</strong> This total exceeds your budget
          {confirmation.budget != null ? ` of ${formatInr(confirmation.budget)}` : ""}. Reply yes
          only if you want to proceed anyway.
        </div>
      ) : (
        <>
          {confirmation.requires_high_value_ack || total > 2000 ? (
            <div className="confirm-warning" role="note">
              <strong>Above ₹2,000.</strong> Genie will ask you to confirm once more after this
              step.
            </div>
          ) : null}
          {confirmation.over_budget ? (
            <div className="confirm-warning" role="note">
              <strong>Over budget.</strong> This order is above your budget
              {confirmation.budget != null ? ` of ${formatInr(confirmation.budget)}` : ""}.
            </div>
          ) : null}
        </>
      )}

      <p className="confirm-question">{confirmation.question || "Place this order?"}</p>

      {resolved ? (
        <p className="confirm-resolved" role="status">
          <CheckIcon width={16} height={16} />
          {confirmation.responseLabel || "Response sent"}
        </p>
      ) : (
        <div className="confirm-actions">
          <button
            type="button"
            className="btn btn-primary confirm-yes"
            onClick={() => onRespond("yes", confirmation.cardId)}
            disabled={buttonsDisabled}
            data-send="yes"
          >
            {yesLabel}
          </button>
          <button
            type="button"
            className="btn btn-secondary confirm-no"
            onClick={() => onRespond("no", confirmation.cardId)}
            disabled={buttonsDisabled}
            data-send="no"
          >
            {noLabel}
          </button>
        </div>
      )}
    </section>
  );
}
