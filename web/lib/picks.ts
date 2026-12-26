import { isCuisineAvailable } from "./cuisineAvailability";
import { baseDishName } from "./dishImages";
import type { OrderHistoryEntry } from "./orderHistory";
import type { DishResult, Profile, RestaurantResult } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export type PickProfile = Pick<Profile, "diet" | "allergens" | "city">;

export interface PickCandidate {
  dish: DishResult;
  restaurantId: string;
  restaurantName: string;
  cuisine: string;
  city: string;
  rating: number | null;
  etaMinutes: number | null;
  isOpen: boolean;
}

export interface RankedPick extends PickCandidate {
  score: number;
  reason: string;
}

export interface PicksResult {
  mode: "personalized" | "popular";
  label: string;
  picks: RankedPick[];
}

function normName(name: string): string {
  return baseDishName(name).trim().toLowerCase();
}

function sameCity(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Client-side safety gate mirroring the backend diet hierarchy and allergen check. */
export function isDishSafeForProfile(
  dish: DishResult,
  diet: string,
  allergens: readonly string[],
): boolean {
  if (dish.blocked || dish.available === false) return false;

  if (allergens.length > 0) {
    if (!Array.isArray(dish.allergens)) return false;
    if (allergens.some((item) => dish.allergens?.includes(item))) return false;
  }

  const veg = (dish.veg_type || "").toLowerCase();
  switch (diet) {
    case "jain":
      if (veg !== "veg") return false;
      // shortcut: search samples omit jain_friendly; backend search already filtered jain, so reject only explicit false
      return dish.jain_friendly !== false;
    case "veg":
      return veg === "veg";
    case "eggetarian":
      return veg === "veg" || veg === "egg";
    case "nonveg":
      return true;
    default:
      return false;
  }
}

export function pickCandidates(
  restaurants: readonly RestaurantResult[],
  profile: PickProfile,
): PickCandidate[] {
  const allergens = profile.allergens ?? [];
  const candidates: PickCandidate[] = [];

  for (const restaurant of restaurants) {
    if (!restaurant || !restaurant.id || !restaurant.name) continue;
    if (restaurant.is_open === false) continue;
    if (!restaurant.city || !sameCity(restaurant.city, profile.city)) continue;
    if (!restaurant.cuisine || !isCuisineAvailable(profile.city, restaurant.cuisine)) continue;
    if (restaurant.out_of_area) continue;

    for (const dish of restaurant.sample_matching_dishes ?? []) {
      if (!dish || !dish.id || !dish.name) continue;
      if (!isDishSafeForProfile(dish, profile.diet, allergens)) continue;
      candidates.push({
        dish,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        cuisine: restaurant.cuisine,
        city: restaurant.city,
        rating: typeof restaurant.rating === "number" ? restaurant.rating : null,
        etaMinutes:
          typeof dish.eta_minutes === "number"
            ? dish.eta_minutes
            : typeof restaurant.eta_minutes === "number"
              ? restaurant.eta_minutes
              : null,
        isOpen: true,
      });
    }
  }
  return candidates;
}

function recency(ts: number, now: number): number {
  if (!Number.isFinite(ts)) return 0;
  const days = Math.max(0, (now - ts) / DAY_MS);
  return 1 / (1 + days / 14);
}

function itemMatches(item: { dish_id?: string; name: string }, candidate: PickCandidate): boolean {
  if (item.dish_id && item.dish_id === candidate.dish.id) return true;
  return normName(item.name) === normName(candidate.dish.name);
}

function comparePicks(a: RankedPick, b: RankedPick): number {
  if (b.score !== a.score) return b.score - a.score;
  const ar = a.rating ?? -1;
  const br = b.rating ?? -1;
  if (br !== ar) return br - ar;
  const ae = a.etaMinutes ?? 999;
  const be = b.etaMinutes ?? 999;
  if (ae !== be) return ae - be;
  if (a.dish.name !== b.dish.name) return a.dish.name < b.dish.name ? -1 : 1;
  if (a.restaurantId !== b.restaurantId) return a.restaurantId < b.restaurantId ? -1 : 1;
  return a.dish.id < b.dish.id ? -1 : a.dish.id > b.dish.id ? 1 : 0;
}

export interface RankOptions {
  city: string;
  now?: number;
}

export function rankPicks(
  candidates: readonly PickCandidate[],
  history: readonly OrderHistoryEntry[],
  { city, now = Date.now() }: RankOptions,
): PicksResult {
  const personalized = history.length > 0;
  const cuisineCounts = new Map<string, number>();
  const cuisineLatest = new Map<string, number>();
  const spiceSamples: Array<{ spice: number; qty: number }> = [];

  if (personalized) {
    for (const entry of history) {
      for (const item of entry.items) {
        const qty = Number.isFinite(item.qty) && item.qty > 0 ? item.qty : 1;
        const matched = candidates.filter((candidate) => itemMatches(item, candidate));
        const cuisines = new Set<string>();
        const spices = new Set<number>();
        for (const candidate of matched) {
          cuisines.add(candidate.cuisine);
          if (typeof candidate.dish.spice_level === "number" && Number.isFinite(candidate.dish.spice_level)) {
            spices.add(candidate.dish.spice_level);
          }
        }
        for (const cuisine of cuisines) {
          cuisineCounts.set(cuisine, (cuisineCounts.get(cuisine) ?? 0) + qty);
          cuisineLatest.set(cuisine, Math.max(cuisineLatest.get(cuisine) ?? 0, entry.ts));
        }
        for (const spice of spices) spiceSamples.push({ spice, qty });
      }
    }
  }

  const spiceTotal = spiceSamples.reduce((sum, sample) => sum + sample.spice * sample.qty, 0);
  const spiceQty = spiceSamples.reduce((sum, sample) => sum + sample.qty, 0);
  const preferredSpice = spiceQty > 0 ? spiceTotal / spiceQty : null;

  const kitchensByDish = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const key = normName(candidate.dish.name);
    const set = kitchensByDish.get(key) ?? new Set<string>();
    set.add(candidate.restaurantId);
    kitchensByDish.set(key, set);
  }

  const picks: RankedPick[] = candidates.map((candidate) => {
    const dishKey = normName(candidate.dish.name);
    const availability = kitchensByDish.get(dishKey)?.size ?? 1;
    const spice = candidate.dish.spice_level;
    const hasSpice = typeof spice === "number" && Number.isFinite(spice);
    const spiceScore =
      preferredSpice !== null && hasSpice
        ? Math.max(0, 1 - Math.abs(spice - preferredSpice) / 4)
        : 0;
    const ratingScore = candidate.rating !== null ? candidate.rating / 5 : 0;
    const openScore = candidate.isOpen ? 1 : 0;

    if (personalized) {
      let dishCount = 0;
      let dishLatest = 0;
      for (const entry of history) {
        for (const item of entry.items) {
          if (!itemMatches(item, candidate)) continue;
          dishCount += Number.isFinite(item.qty) && item.qty > 0 ? item.qty : 1;
          dishLatest = Math.max(dishLatest, entry.ts);
        }
      }
      const cuisineCount = cuisineCounts.get(candidate.cuisine) ?? 0;
      const cuisineTs = cuisineLatest.get(candidate.cuisine) ?? 0;
      const score =
        dishCount * 6 +
        (dishLatest ? recency(dishLatest, now) * 4 : 0) +
        cuisineCount * 1.5 +
        (cuisineTs ? recency(cuisineTs, now) * 2 : 0) +
        spiceScore * 1.5 +
        openScore +
        ratingScore * 0.5;

      let reason: string;
      if (dishCount >= 1) {
        reason = dishCount === 1 ? "Ordered once" : `Ordered ${dishCount}x`;
      } else if (cuisineCount > 0) {
        reason = `Because you like ${candidate.cuisine}`;
      } else if (preferredSpice !== null && hasSpice && Math.abs(spice - preferredSpice) <= 1) {
        reason = "Matches your usual spice";
      } else if (candidate.rating !== null) {
        reason = `Rated ${candidate.rating.toFixed(1)}`;
      } else {
        reason = "Open now";
      }
      return { ...candidate, score, reason };
    }

    const etaScore =
      candidate.etaMinutes !== null ? Math.max(0, 1 - candidate.etaMinutes / 60) : 0;
    const score = ratingScore * 10 + availability * 2 + openScore + etaScore;
    const reason =
      candidate.rating !== null
        ? `Rated ${candidate.rating.toFixed(1)}`
        : availability > 1
          ? `On ${availability} menus in ${city}`
          : "Open now";
    return { ...candidate, score, reason };
  });

  picks.sort(comparePicks);

  return {
    mode: personalized ? "personalized" : "popular",
    label: personalized ? "Picks for you" : `Popular in ${city}`,
    picks,
  };
}
