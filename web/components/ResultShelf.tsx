"use client";

import { useId, useState } from "react";
import { DishCard } from "@/components/DishCard";
import { RestaurantCard } from "@/components/RestaurantCard";
import type { TurnResults } from "@/lib/types";

interface ResultShelfProps {
  results: TurnResults;
  disabled?: boolean;
  onSendMessage: (text: string) => void;
}

const MENU_PREVIEW_COUNT = 4;

export function ResultShelf({ results, disabled = false, onSendMessage }: ResultShelfProps) {
  const [showAll, setShowAll] = useState(false);
  const id = useId();
  const restaurantHeadingId = `${id}-restaurants`;
  const menuHeadingId = `${id}-menu`;
  const restaurants = results.restaurants ?? [];
  const menu = results.menu ?? null;
  const menuDishes = menu?.dishes ?? [];
  const visibleDishes = showAll ? menuDishes : menuDishes.slice(0, MENU_PREVIEW_COUNT);

  if (restaurants.length === 0 && menuDishes.length === 0) return null;

  return (
    <div className="result-shelf">
      {restaurants.length > 0 ? (
        <section className="shelf-section" aria-labelledby={restaurantHeadingId}>
          <div className="shelf-head">
            <h2 id={restaurantHeadingId} className="shelf-title">
              Restaurants that fit
            </h2>
            {results.restaurantsTotal != null ? (
              <span className="shelf-count">{results.restaurantsTotal} found</span>
            ) : null}
          </div>
          <div className="restaurant-grid">
            {restaurants.map((restaurant) => (
              <RestaurantCard
                key={restaurant.id}
                restaurant={restaurant}
                disabled={disabled}
                onSendMessage={onSendMessage}
              />
            ))}
          </div>
          {results.restaurantsHint ? (
            <p className="shelf-hint">{results.restaurantsHint}</p>
          ) : null}
        </section>
      ) : null}

      {menuDishes.length > 0 ? (
        <section className="shelf-section" aria-labelledby={menuHeadingId}>
          <div className="shelf-head">
            <h2 id={menuHeadingId} className="shelf-title">
              {menu?.restaurant?.name ? `Menu · ${menu.restaurant.name}` : "Menu"}
            </h2>
            <span className="shelf-count">
              {menu?.count ?? menuDishes.length} dish{(menu?.count ?? menuDishes.length) === 1 ? "" : "es"}
            </span>
          </div>
          <div className="dish-grid">
            {visibleDishes.map((dish) => (
              <DishCard
                key={dish.id}
                dish={dish}
                cuisine={menu?.restaurant?.cuisine}
                disabled={disabled}
                onSendMessage={onSendMessage}
              />
            ))}
          </div>
          {menuDishes.length > MENU_PREVIEW_COUNT ? (
            <button
              type="button"
              className="btn btn-secondary btn-small shelf-more"
              onClick={() => setShowAll((current) => !current)}
            >
              {showAll
                ? "Show fewer dishes"
                : `Show all ${menuDishes.length} dishes`}
            </button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
