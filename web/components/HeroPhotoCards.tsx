"use client";

import { ArrowRightIcon } from "@/components/Icons";
import { HERO_DISHES, type HeroDishChoice } from "@/lib/constants";

interface HeroPhotoCardsProps {
  onPick: (dish: HeroDishChoice) => void;
  activeDish?: string | null;
  disabled?: boolean;
}

export function HeroPhotoCards({ onPick, activeDish = null, disabled = false }: HeroPhotoCardsProps) {
  return (
    <div className="food-collage hero-photo-cards">
      {HERO_DISHES.map((dish) => {
        const active = activeDish === dish.name;
        return (
          <button
            key={dish.id}
            type="button"
            className={`food-card food-card-choice ${dish.className}${active ? " is-active" : ""}`}
            onClick={() => onPick(dish)}
            disabled={disabled}
            aria-pressed={active}
            aria-label={`Explore ${dish.name}, ${dish.cuisine}`}
            title={`Show ${dish.cuisine} picks for ${dish.name}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="food-card-img"
              src={dish.image}
              alt=""
              width={400}
              height={600}
              loading="eager"
              decoding="async"
            />
            <span className={`food-tag${dish.className === "food-card-main" ? " food-tag-dark" : ""}`}>
              {dish.tag}
            </span>
            {dish.className === "food-card-main" ? (
              <span className="food-card-btn" aria-hidden="true">
                <ArrowRightIcon width={20} height={20} />
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
