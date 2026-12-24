import { describe, expect, it } from "vitest";
import {
  getAvailableCuisines,
  getCuisineCoverage,
  getUnavailableCuisines,
  isCuisineAvailable,
} from "../lib/cuisineAvailability";

describe("city cuisine availability helper", () => {
  it("matches the DATA_BRIEF 3.2 table for missing and present cuisines", () => {
    expect(isCuisineAvailable("Bengaluru", "Biryani")).toBe(false);
    expect(isCuisineAvailable("Bengaluru", "South Indian")).toBe(true);
    expect(isCuisineAvailable("Pune", "Biryani")).toBe(false);
    expect(isCuisineAvailable("Pune", "Chinese")).toBe(true);
    expect(isCuisineAvailable("Mumbai", "Desserts")).toBe(false);
    expect(isCuisineAvailable("Hyderabad", "Desserts")).toBe(false);
    expect(isCuisineAvailable("Hyderabad", "Chinese")).toBe(false);
    expect(isCuisineAvailable("Hyderabad", "Biryani")).toBe(true);
    expect(isCuisineAvailable("Delhi", "Biryani")).toBe(false);
    expect(isCuisineAvailable("Chennai", "Biryani")).toBe(true);
  });

  it("returns open/total coverage and normalizes city/cuisine casing", () => {
    expect(getCuisineCoverage("bengaluru", "chinese")).toEqual({ open: 3, total: 4 });
    expect(getCuisineCoverage("CHENNAI", "north indian")).toEqual({ open: 0, total: 1 });
    expect(getCuisineCoverage("Atlantis", "Biryani")).toBeNull();
    expect(isCuisineAvailable("Bengaluru", "Pizza")).toBe(false);
  });

  it("lists available and unavailable cuisines for a city", () => {
    expect(getAvailableCuisines("Bengaluru")).toEqual([
      "Chinese",
      "Desserts",
      "North Indian",
      "South Indian",
      "Street Food",
    ]);
    expect(getUnavailableCuisines("Bengaluru")).toEqual(["Biryani", "Healthy", "Seafood"]);
    expect(getAvailableCuisines("Pune")).toEqual([
      "Chinese",
      "Desserts",
      "North Indian",
      "South Indian",
      "Street Food",
    ]);
    expect(getUnavailableCuisines("Pune")).toEqual(["Biryani", "Healthy", "Seafood"]);
  });
});
