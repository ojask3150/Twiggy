"use client";

import { DishImage } from "@/components/DishImage";
import { AllergenChips, SpiceMeter, VegMark } from "@/components/FoodMarks";
import { PlusIcon } from "@/components/Icons";
import { formatInr } from "@/lib/format";
import { blockedMessage } from "@/lib/turnState";
import { usePointerTilt } from "@/lib/usePointerTilt";
import type { DishResult } from "@/lib/types";

interface DishCardProps {
  dish: DishResult;
  cuisine?: string | null;
  disabled?: boolean;
  onSendMessage: (text: string) => void;
  actionLabel?: string;
}

export function DishCard({
  dish,
  cuisine,
  disabled = false,
  onSendMessage,
  actionLabel = "Add to cart",
}: DishCardProps) {
  const blocked = Boolean(dish.blocked) || dish.available === false;
  const addMessage = `Add ${dish.name} (${dish.id})`;
  const isDefaultAction = actionLabel === "Add to cart";
  const actionAriaLabel = isDefaultAction
    ? `Add ${dish.name} (${dish.id}) to cart`
    : `${actionLabel}: ${dish.name} (${dish.id})`;
  const tiltRef = usePointerTilt<HTMLElement>(4);
  const timeLabel =
    dish.prep_minutes != null
      ? `${dish.prep_minutes} min prep`
      : dish.eta_minutes != null
        ? `${dish.eta_minutes} min`
        : "Freshly made";

  return (
    <article
      ref={tiltRef}
      className={`dish-card${blocked ? " is-blocked" : ""}`}
      aria-label={dish.name}
    >
      <div className="dish-card-media">
        <DishImage name={dish.name} cuisine={cuisine} />
        <span className="dish-diet-pill">
          <VegMark vegType={dish.veg_type} />
        </span>
        <span className="dish-price-pill">{formatInr(dish.price)}</span>
        {blocked ? <span className="dish-blocked-ribbon">Blocked</span> : null}
      </div>

      <div className="dish-card-body">
        <h3 className="dish-name">{dish.name}</h3>
        <div className="dish-meta">
          <SpiceMeter level={dish.spice_level} />
          <span className="meta-sep" aria-hidden="true" />
          <span className="dish-time">{timeLabel}</span>
        </div>
        <AllergenChips allergens={dish.allergens} />

        {blocked ? (
          <>
            <p className="dish-blocked-note">{blockedMessage(dish)}</p>
            <button type="button" className="btn btn-secondary btn-small dish-add-btn" disabled>
              Blocked
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-small dish-add-btn"
            onClick={() => onSendMessage(addMessage)}
            disabled={disabled}
            aria-label={actionAriaLabel}
          >
            <PlusIcon width={16} height={16} />
            {actionLabel}
          </button>
        )}
      </div>
    </article>
  );
}
