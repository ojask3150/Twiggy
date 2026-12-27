"use client";

import { useId } from "react";
import { CardCarousel, type CarouselItem } from "@/components/CardCarousel";
import { DishCard } from "@/components/DishCard";
import { RestaurantCard } from "@/components/RestaurantCard";
import type { TurnResults } from "@/lib/types";

interface ResultShelfProps {
  results: TurnResults;
  disabled?: boolean;
  onSendMessage: (text: string) => void;
}

export function ResultShelf({ results, disabled = false, onSendMessage }: ResultShelfProps) {
  const id = useId();
  const restaurantHeadingId = `${id}-restaurants`;
  const menuHeadingId = `${id}-menu`;
  const restaurants = results.restaurants ?? [];
  const menu = results.menu ?? null;
  const menuDishes = menu?.dishes ?? [];

  if (restaurants.length === 0 && menuDishes.length === 0) return null;

  const restaurantItems: CarouselItem[] = restaurants.map((restaurant) => ({
    key: restaurant.id,
    content: (
      <RestaurantCard
        restaurant={restaurant}
        disabled={disabled}
        onSendMessage={onSendMessage}
      />
    ),
  }));

  const dishItems: CarouselItem[] = menuDishes.map((dish) => ({
    key: dish.id,
    content: (
      <DishCard
        dish={dish}
        cuisine={menu?.restaurant?.cuisine}
        disabled={disabled}
        onSendMessage={onSendMessage}
      />
    ),
  }));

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
          <CardCarousel
            label="Restaurants that fit"
            items={restaurantItems}
            slideClassName="carousel-slide-restaurant"
          />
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
          <CardCarousel
            label="Menu dishes"
            items={dishItems}
            slideClassName="carousel-slide-dish"
          />
        </section>
      ) : null}
    </div>
  );
}
