"use client";

import { CUISINES, CUISINE_EMOJI, type Cuisine } from "@/lib/constants";
import { isCuisineAvailable } from "@/lib/cuisineAvailability";

interface CuisineChipsProps {
  selected: Cuisine | "All";
  onSelect: (cuisine: Cuisine | "All") => void;
  city?: string | null;
  disabled?: boolean;
  ariaLabel?: string;
}

const ALL_CUISINES: ReadonlyArray<Cuisine | "All"> = ["All", ...CUISINES];

export function CuisineChips({
  selected,
  onSelect,
  city = null,
  disabled = false,
  ariaLabel = "Browse by cuisine",
}: CuisineChipsProps) {
  return (
    <div className="filter-row cuisine-chips" role="group" aria-label={ariaLabel}>
      {ALL_CUISINES.map((cuisine) => {
        const isAll = cuisine === "All";
        const unavailable =
          !isAll && Boolean(city) && !isCuisineAvailable(city as string, cuisine as Cuisine);
        const active = selected === cuisine;
        const label = isAll ? "All" : cuisine;
        const title = unavailable
          ? `${cuisine} isn't available in ${city} right now.`
          : isAll
            ? "Show every cuisine"
            : `Show ${cuisine} in ${city || "your city"}`;
        return (
          <button
            key={cuisine}
            type="button"
            className={`filter-chip cuisine-chip${isAll && active ? " filter-chip-ink" : ""}${
              active ? " is-active" : ""
            }${unavailable ? " is-unavailable" : ""}`}
            onClick={() => onSelect(cuisine)}
            disabled={disabled}
            aria-pressed={active}
            aria-label={`${label}${unavailable ? `, not available in ${city}` : ""}`}
            title={title}
          >
            {!isAll ? (
              <span className="cuisine-emoji" aria-hidden="true">
                {CUISINE_EMOJI[cuisine as Cuisine]}
              </span>
            ) : null}
            <span>{label}</span>
            {unavailable ? (
              <span className="cuisine-unavailable-badge">Not in {city}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
