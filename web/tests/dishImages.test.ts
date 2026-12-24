import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  baseDishName,
  CUISINE_VISUALS,
  DEFAULT_VISUAL,
  DISH_IMAGES,
  dishVisual,
  restaurantVisual,
} from "../lib/dishImages";

describe("dish image lookup", () => {
  it("strips every variant suffix before lookup", () => {
    for (const variant of ["Regular", "Large", "Special", "Combo", "Coastal"]) {
      expect(baseDishName(`Mysore Masala Dosa (${variant})`)).toBe("Mysore Masala Dosa");
    }
    expect(baseDishName("Paneer Butter Masala")).toBe("Paneer Butter Masala");
    expect(baseDishName("Mystery Dish (Family)")).toBe("Mystery Dish (Family)");
  });

  it("maps a variant dish name to its base WebP", () => {
    const visual = dishVisual("Paneer Butter Masala (Large)", "North Indian");
    expect(visual.image).toBe("/dishes/paneer-butter-masala.webp");
    expect(visual.slug).toBe("paneer-butter-masala");
  });

  it("falls back to a cuisine-coloured tile with an emoji", () => {
    const visual = dishVisual("Unknown Family Dish (Combo)", "Desserts");
    expect(visual.image).toBeNull();
    expect(visual.emoji).toBe(CUISINE_VISUALS.Desserts.emoji);
    expect(visual.bg).toBe(CUISINE_VISUALS.Desserts.bg);
  });

  it("uses only the cuisine field for restaurant visuals, never the name", () => {
    expect(restaurantVisual("South Indian").image).toBe("/dishes/masala-dosa.webp");
    expect(restaurantVisual("Dosa Junction 7")).toEqual(DEFAULT_VISUAL);
    expect(restaurantVisual(null)).toEqual(DEFAULT_VISUAL);
  });

  it("has all 46 base-dish WebP files on disk", () => {
    const entries = Object.entries(DISH_IMAGES);
    expect(entries).toHaveLength(46);
    for (const [, slug] of entries) {
      const file = path.join(process.cwd(), "public", "dishes", `${slug}.webp`);
      expect(existsSync(file), `${file} should exist`).toBe(true);
    }
  });
});
