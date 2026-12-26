"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DishImage } from "@/components/DishImage";
import { SpiceMeter, VegMark } from "@/components/FoodMarks";
import { apiJson, isAbortError } from "@/lib/api";
import { baseDishName } from "@/lib/dishImages";
import { formatInr } from "@/lib/format";
import { loadOrderHistory, type OrderHistoryEntry } from "@/lib/orderHistory";
import { pickCandidates, rankPicks, type RankedPick } from "@/lib/picks";
import { useReduceEffects } from "@/lib/useReduceEffects";
import type { DishResult, Profile, RestaurantResult, RestaurantSearchResponse } from "@/lib/types";

interface PicksRailProps {
  token: string;
  profile: Profile;
  onOpenDish: (dish: DishResult) => void;
}

const MAX_PICKS = 10;
const AUTO_SCROLL_PX_PER_SEC = 18;

export function PicksRail({ token, profile, onOpenDish }: PicksRailProps) {
  const { reduced } = useReduceEffects();
  const [history, setHistory] = useState<OrderHistoryEntry[] | null>(null);
  const [restaurants, setRestaurants] = useState<RestaurantResult[] | null>(null);
  const [userPaused, setUserPaused] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHistory(loadOrderHistory());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setRestaurants(null);
    const params = new URLSearchParams({ city: profile.city, limit: "50" });
    apiJson<RestaurantSearchResponse>(`/api/restaurants?${params.toString()}`, {
      token,
      signal: controller.signal,
    })
      .then((response) => {
        if (controller.signal.aborted) return;
        setRestaurants(Array.isArray(response.restaurants) ? response.restaurants : []);
      })
      .catch((caught) => {
        if (controller.signal.aborted || isAbortError(caught)) return;
        setRestaurants([]);
      });
    return () => controller.abort();
  }, [profile.city, token]);

  const ranked = useMemo(() => {
    if (!history || !restaurants) return null;
    const candidates = pickCandidates(restaurants, profile);
    const result = rankPicks(candidates, history, { city: profile.city });
    const seen = new Set<string>();
    const picks: RankedPick[] = [];
    for (const pick of result.picks) {
      const key = `${pick.cuisine}|${baseDishName(pick.dish.name).toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      picks.push(pick);
      if (picks.length >= MAX_PICKS) break;
    }
    return { ...result, picks };
  }, [history, profile, restaurants]);

  useEffect(() => {
    if (reduced || userPaused || !ranked || ranked.picks.length === 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;
    let last = performance.now();

    const step = (time: number) => {
      const delta = Math.min(64, time - last);
      last = time;
      const hovered =
        typeof viewport.matches === "function" && viewport.matches(":hover");
      const focused = viewport.contains(document.activeElement);
      if (!hovered && !focused && !document.hidden) {
        const max = viewport.scrollWidth - viewport.clientWidth;
        if (max > 1) {
          const next = viewport.scrollLeft + (AUTO_SCROLL_PX_PER_SEC * delta) / 1000;
          viewport.scrollLeft = next >= max ? 0 : next;
        }
      }
      frame = window.requestAnimationFrame(step);
    };

    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [ranked, reduced, userPaused]);

  if (!ranked || ranked.picks.length === 0) return null;

  return (
    <section className="picks-rail" aria-labelledby="picks-rail-title">
      <div className="picks-head">
        <div>
          <p className="eyebrow">
            {ranked.mode === "personalized" ? "From your orders" : "Dataset favourites"}
          </p>
          <h2 id="picks-rail-title">{ranked.label}</h2>
        </div>
        {!reduced && ranked.picks.length > 1 ? (
          <button
            type="button"
            className="picks-toggle"
            aria-pressed={userPaused}
            onClick={() => setUserPaused((value) => !value)}
          >
            {userPaused ? "Play picks" : "Pause picks"}
          </button>
        ) : null}
      </div>

      <div
        ref={viewportRef}
        className={`picks-viewport${reduced ? " is-static" : ""}`}
        aria-label={`${ranked.label}, scroll horizontally for more`}
      >
        <ul className="picks-track">
          {ranked.picks.map((pick) => (
            <li key={`${pick.restaurantId}-${pick.dish.id}`}>
              <button
                type="button"
                className="pick-card"
                onClick={() => onOpenDish(pick.dish)}
                aria-label={`Open ${pick.dish.name} from ${pick.restaurantName}`}
              >
                <span className="pick-media">
                  <DishImage name={pick.dish.name} cuisine={pick.cuisine} decorative />
                </span>
                <span className="pick-reason">{pick.reason}</span>
                <span className="pick-name">{pick.dish.name}</span>
                <span className="pick-meta">
                  {pick.cuisine} · {pick.restaurantName}
                </span>
                <span className="pick-facts">
                  <VegMark vegType={pick.dish.veg_type} />
                  <SpiceMeter level={pick.dish.spice_level} />
                  <span className="pick-price">{formatInr(pick.dish.price)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
