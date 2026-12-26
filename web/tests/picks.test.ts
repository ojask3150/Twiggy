import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOrderHistory, recordOrderUpdate } from "../lib/orderHistory";
import { pickCandidates, rankPicks, type PickCandidate } from "../lib/picks";
import type { DishResult, OrderUpdateEvent, RestaurantResult } from "../lib/types";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26);

function dish(overrides: Partial<DishResult> & Pick<DishResult, "id" | "name">): DishResult {
  return {
    price: 120,
    spice_level: 2,
    veg_type: "veg",
    allergens: [],
    ...overrides,
  };
}

function candidate(
  id: string,
  name: string,
  cuisine: string,
  spice: number,
  restaurantId = `r-${id}`,
  rating = 4.2,
): PickCandidate {
  return {
    dish: dish({ id, name, spice_level: spice }),
    restaurantId,
    restaurantName: `Kitchen ${restaurantId}`,
    cuisine,
    city: "Bengaluru",
    rating,
    etaMinutes: 20,
    isOpen: true,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pick hard filters", () => {
  it("excludes allergen, diet, blocked, closed, other-city, and unavailable-cuisine dishes", () => {
    const restaurants: RestaurantResult[] = [
      {
        id: "r1",
        name: "Dosa Palace",
        city: "Bengaluru",
        cuisine: "South Indian",
        rating: 4.6,
        is_open: true,
        sample_matching_dishes: [
          dish({ id: "d-safe", name: "Masala Dosa", allergens: [] }),
          dish({ id: "d-peanut", name: "Peanut Chikki", allergens: ["peanut"] }),
          dish({ id: "d-nonveg", name: "Chicken Curry", veg_type: "nonveg", allergens: [] }),
          dish({ id: "d-blocked", name: "Blocked Dish", blocked: true }),
          dish({ id: "d-jain-no", name: "Non-Jain Dosa", jain_friendly: false }),
          dish({ id: "d-jain-yes", name: "Jain Dosa", jain_friendly: true }),
        ],
      },
      {
        id: "r2",
        name: "Closed Kitchen",
        city: "Bengaluru",
        cuisine: "South Indian",
        is_open: false,
        sample_matching_dishes: [dish({ id: "d-closed", name: "Closed Dosa" })],
      },
      {
        id: "r3",
        name: "Mumbai Kitchen",
        city: "Mumbai",
        cuisine: "South Indian",
        is_open: true,
        sample_matching_dishes: [dish({ id: "d-mumbai", name: "Mumbai Dosa" })],
      },
      {
        id: "r4",
        name: "Healthy Kitchen",
        city: "Bengaluru",
        cuisine: "Healthy",
        is_open: true,
        sample_matching_dishes: [dish({ id: "d-healthy", name: "Quinoa Salad" })],
      },
    ];

    const vegPeanut = pickCandidates(restaurants, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });
    expect(vegPeanut.map((item) => item.dish.id)).toEqual([
      "d-safe",
      "d-jain-no",
      "d-jain-yes",
    ]);

    const jain = pickCandidates(restaurants, {
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
    });
    expect(jain.map((item) => item.dish.id)).toEqual(["d-safe", "d-peanut", "d-jain-yes"]);
  });
});

describe("picks ranking", () => {
  it("ranks returning users deterministically by order frequency, recency, cuisine and spice", () => {
    const candidates = [
      candidate("d1", "Masala Dosa", "South Indian", 4),
      candidate("d2", "Idli Sambar", "South Indian", 2),
      candidate("d3", "Rava Upma", "South Indian", 1),
      candidate("d4", "Butter Chicken", "North Indian", 3),
    ];
    const history = [
      { order_id: "o1", ts: NOW - 1 * DAY, items: [{ dish_id: "d1", name: "Masala Dosa", qty: 2 }] },
      { order_id: "o2", ts: NOW - 20 * DAY, items: [{ dish_id: "d1", name: "Masala Dosa", qty: 1 }] },
      { order_id: "o3", ts: NOW - 2 * DAY, items: [{ dish_id: "d2", name: "Idli Sambar", qty: 1 }] },
    ];

    const first = rankPicks(candidates, history, { city: "Bengaluru", now: NOW });
    const second = rankPicks(candidates, history, { city: "Bengaluru", now: NOW });

    expect(first.mode).toBe("personalized");
    expect(first.label).toBe("Picks for you");
    expect(first.picks.map((pick) => pick.dish.id)).toEqual(["d1", "d2", "d3", "d4"]);
    expect(first.picks[0].reason).toBe("Ordered 3x");
    expect(first.picks[1].reason).toBe("Ordered once");
    expect(first.picks[2].reason).toBe("Because you like South Indian");
    expect(first.picks[3].reason).toBe("Matches your usual spice");
    expect(first.picks).toEqual(second.picks);
    expect(first.picks.every((pick) => !pick.reason.includes("%"))).toBe(true);
  });

  it("prefers a dish matching the spice level of past orders over a milder same-cuisine dish", () => {
    const candidates = [
      candidate("hot-ordered", "Hot Dish", "South Indian", 5),
      candidate("hot-other", "Spicy Paneer", "South Indian", 5),
      candidate("mild-other", "Mild Rice", "South Indian", 1),
    ];
    const history = [
      { order_id: "o1", ts: NOW - 1 * DAY, items: [{ dish_id: "hot-ordered", name: "Hot Dish", qty: 1 }] },
    ];

    const result = rankPicks(candidates, history, { city: "Bengaluru", now: NOW });
    const ids = result.picks.map((pick) => pick.dish.id);
    expect(ids.indexOf("hot-other")).toBeLessThan(ids.indexOf("mild-other"));
  });

  it("gives more recent repeat orders a higher score than stale ones", () => {
    const candidates = [
      candidate("recent", "Recent Dish", "Chinese", 3),
      candidate("stale", "Stale Dish", "Chinese", 3),
    ];
    const history = [
      { order_id: "o1", ts: NOW - 1 * DAY, items: [{ dish_id: "recent", name: "Recent Dish", qty: 1 }] },
      { order_id: "o2", ts: NOW - 60 * DAY, items: [{ dish_id: "stale", name: "Stale Dish", qty: 1 }] },
    ];

    const result = rankPicks(candidates, history, { city: "Bengaluru", now: NOW });
    expect(result.picks.map((pick) => pick.dish.id)).toEqual(["recent", "stale"]);
  });

  it("labels new users Popular in <city> with deterministic dataset-fact reasons", () => {
    const candidates = [
      candidate("a1", "Masala Dosa", "South Indian", 3, "r1", 4.5),
      candidate("a2", "Masala Dosa", "South Indian", 3, "r2", 4.5),
      candidate("b1", "Idli Sambar", "South Indian", 2, "r3", 4.5),
    ];
    const result = rankPicks(candidates, [], { city: "Bengaluru", now: NOW });

    expect(result.mode).toBe("popular");
    expect(result.label).toBe("Popular in Bengaluru");
    expect(result.label.toLowerCase()).not.toContain("trending");
    expect(result.picks[0].dish.name).toBe("Masala Dosa");
    expect(result.picks[0].reason).toBe("Rated 4.5");
    expect(result.picks.map((pick) => pick.dish.id)).toEqual(["a1", "a2", "b1"]);
    expect(result.picks.every((pick) => !pick.reason.includes("%"))).toBe(true);
  });
});

describe("order history from order_update events", () => {
  it("stores one entry per order and updates items without duplicating status updates", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
    });

    const base = {
      type: "order_update",
      order_id: "ord_1",
      items: [{ dish_id: "d1", name: "Masala Dosa", qty: 2 }],
    } as OrderUpdateEvent;

    recordOrderUpdate({ ...base, status: "PLACED", ts: "2026-12-25T10:00:00Z" }, NOW);
    recordOrderUpdate({ ...base, status: "PREPARING", ts: "2026-12-25T10:05:00Z" }, NOW);
    recordOrderUpdate(
      {
        ...base,
        order_id: "ord_2",
        status: "PLACED",
        items: [{ dish_id: "d2", name: "Idli Sambar", qty: 1 }],
        ts: "2026-12-26T10:00:00Z",
      },
      NOW,
    );

    const history = loadOrderHistory();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ order_id: "ord_1", ts: Date.parse("2026-12-25T10:00:00Z") });
    expect(history[0].items).toEqual([{ dish_id: "d1", name: "Masala Dosa", qty: 2 }]);
    expect(history[1].order_id).toBe("ord_2");
  });
});
