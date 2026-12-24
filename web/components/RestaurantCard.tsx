"use client";

import { DishImage } from "@/components/DishImage";
import { AllergenChips, SpiceMeter, VegMark } from "@/components/FoodMarks";
import { ArrowRightIcon, PlusIcon, StarIcon } from "@/components/Icons";
import { restaurantVisual } from "@/lib/dishImages";
import { formatInr } from "@/lib/format";
import { usePointerTilt } from "@/lib/usePointerTilt";
import type { DishResult, RestaurantResult } from "@/lib/types";

interface RestaurantCardProps {
  restaurant: RestaurantResult;
  disabled?: boolean;
  onSendMessage: (text: string) => void;
  onViewMenu?: () => void;
}

function MiniDish({
  dish,
  cuisine,
  disabled,
  onSendMessage,
}: {
  dish: DishResult;
  cuisine?: string | null;
  disabled: boolean;
  onSendMessage: (text: string) => void;
}) {
  return (
    <li className="mini-dish">
      <DishImage name={dish.name} cuisine={cuisine} className="mini-dish-image" />
      <div className="mini-dish-copy">
        <span className="mini-dish-name">{dish.name}</span>
        <span className="mini-dish-meta">
          <VegMark vegType={dish.veg_type} />
          <span>{formatInr(dish.price)}</span>
          <span className="meta-sep" aria-hidden="true" />
          <SpiceMeter level={dish.spice_level} />
        </span>
        <AllergenChips allergens={dish.allergens} />
      </div>
      <button
        type="button"
        className="mini-add-btn"
        onClick={() => onSendMessage(`Add ${dish.name} (${dish.id})`)}
        disabled={disabled}
        aria-label={`Add ${dish.name} (${dish.id}) to cart`}
      >
        <PlusIcon width={18} height={18} />
      </button>
    </li>
  );
}

export function RestaurantCard({
  restaurant,
  disabled = false,
  onSendMessage,
  onViewMenu,
}: RestaurantCardProps) {
  const visual = restaurantVisual(restaurant.cuisine);
  const open = restaurant.is_open !== false;
  const samples = restaurant.sample_matching_dishes ?? [];
  const tiltRef = usePointerTilt<HTMLElement>(3.5);

  return (
    <article
      ref={tiltRef}
      className={`restaurant-card${open ? "" : " is-closed"}`}
      aria-label={restaurant.name}
    >
      <div className="restaurant-media">
        {visual.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="restaurant-img"
            src={visual.image}
            alt=""
            width={600}
            height={360}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span
            className="restaurant-fallback"
            style={{ backgroundColor: visual.bg, color: visual.ink }}
            aria-hidden="true"
          >
            {visual.emoji}
          </span>
        )}
        <span className="restaurant-cuisine-pill">{restaurant.cuisine || "Kitchen"}</span>
        <span className={`restaurant-open-pill${open ? "" : " is-closed"}`}>
          {open ? "Open" : "Closed"}
        </span>
      </div>

      <div className="restaurant-body">
        <div className="restaurant-title-row">
          <h3 className="restaurant-name">{restaurant.name}</h3>
          {restaurant.rating != null ? (
            <span className="restaurant-rating" aria-label={`Rated ${restaurant.rating} out of 5`}>
              <StarIcon width={14} height={14} />
              {restaurant.rating.toFixed(1)}
            </span>
          ) : null}
        </div>

        <p className="restaurant-meta">
          {[restaurant.cuisine, restaurant.city].filter(Boolean).join(" · ")}
        </p>

        <div className="restaurant-facts">
          {restaurant.eta_minutes != null ? (
            <span className="fact-pill">{restaurant.eta_minutes} min</span>
          ) : null}
          {restaurant.matching_dishes_count != null ? (
            <span className="fact-pill">
              {restaurant.matching_dishes_count} matching dish
              {restaurant.matching_dishes_count === 1 ? "" : "es"}
            </span>
          ) : null}
          {restaurant.out_of_area ? <span className="fact-pill fact-warn">Outside area</span> : null}
          {!open ? <span className="fact-pill fact-warn">Not taking orders</span> : null}
        </div>

        {samples.length > 0 ? (
          <ul className="mini-dish-list" aria-label={`Sample dishes at ${restaurant.name}`}>
            {samples.slice(0, 2).map((dish) => (
              <MiniDish
                key={dish.id}
                dish={dish}
                cuisine={restaurant.cuisine}
                disabled={disabled}
                onSendMessage={onSendMessage}
              />
            ))}
          </ul>
        ) : null}

        <div className="restaurant-card-actions">
          <button
            type="button"
            className="btn btn-secondary btn-small restaurant-menu-btn"
            onClick={
              onViewMenu
                ? onViewMenu
                : () =>
                    onSendMessage(`Show me the menu for ${restaurant.name} (${restaurant.id})`)
            }
            disabled={disabled}
            aria-label={
              onViewMenu
                ? `View the menu for ${restaurant.name}`
                : `Show the menu for ${restaurant.name}`
            }
          >
            {onViewMenu ? "View menu" : "Show menu"}
            <ArrowRightIcon width={16} height={16} />
          </button>
          {onViewMenu ? (
            <button
              type="button"
              className="btn btn-primary btn-small home-order-genie-btn"
              onClick={() =>
                onSendMessage(`Show me the menu for ${restaurant.name} (${restaurant.id})`)
              }
              disabled={disabled}
              aria-label={`Order from ${restaurant.name} with Genie`}
            >
              Order with Genie
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
