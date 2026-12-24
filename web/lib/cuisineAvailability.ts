import { CUISINES, type Cuisine } from "./constants";

export interface CuisineCoverage {
  open: number;
  total: number;
}

type CityName = "Bengaluru" | "Chennai" | "Delhi" | "Hyderabad" | "Mumbai" | "Pune";

const COVERAGE: Record<CityName, Record<Cuisine, CuisineCoverage>> = {
  Bengaluru: {
    Biryani: { open: 0, total: 0 },
    Chinese: { open: 3, total: 4 },
    Desserts: { open: 5, total: 5 },
    Healthy: { open: 0, total: 0 },
    "North Indian": { open: 5, total: 5 },
    Seafood: { open: 0, total: 0 },
    "South Indian": { open: 2, total: 2 },
    "Street Food": { open: 3, total: 4 },
  },
  Chennai: {
    Biryani: { open: 5, total: 5 },
    Chinese: { open: 1, total: 1 },
    Desserts: { open: 0, total: 0 },
    Healthy: { open: 4, total: 4 },
    "North Indian": { open: 0, total: 1 },
    Seafood: { open: 4, total: 4 },
    "South Indian": { open: 5, total: 5 },
    "Street Food": { open: 0, total: 0 },
  },
  Delhi: {
    Biryani: { open: 0, total: 0 },
    Chinese: { open: 4, total: 4 },
    Desserts: { open: 3, total: 4 },
    Healthy: { open: 1, total: 1 },
    "North Indian": { open: 4, total: 4 },
    Seafood: { open: 2, total: 2 },
    "South Indian": { open: 0, total: 0 },
    "Street Food": { open: 4, total: 5 },
  },
  Hyderabad: {
    Biryani: { open: 4, total: 5 },
    Chinese: { open: 0, total: 0 },
    Desserts: { open: 0, total: 0 },
    Healthy: { open: 5, total: 5 },
    "North Indian": { open: 0, total: 0 },
    Seafood: { open: 5, total: 5 },
    "South Indian": { open: 5, total: 5 },
    "Street Food": { open: 0, total: 0 },
  },
  Mumbai: {
    Biryani: { open: 4, total: 4 },
    Chinese: { open: 1, total: 1 },
    Desserts: { open: 0, total: 0 },
    Healthy: { open: 5, total: 5 },
    "North Indian": { open: 0, total: 0 },
    Seafood: { open: 3, total: 4 },
    "South Indian": { open: 3, total: 4 },
    "Street Food": { open: 2, total: 2 },
  },
  Pune: {
    Biryani: { open: 0, total: 0 },
    Chinese: { open: 5, total: 5 },
    Desserts: { open: 4, total: 4 },
    Healthy: { open: 0, total: 0 },
    "North Indian": { open: 4, total: 5 },
    Seafood: { open: 0, total: 0 },
    "South Indian": { open: 2, total: 2 },
    "Street Food": { open: 4, total: 4 },
  },
};

function canonicalCity(city: string): CityName | null {
  const key = (city || "").trim().toLowerCase();
  const match = (Object.keys(COVERAGE) as CityName[]).find((name) => name.toLowerCase() === key);
  return match ?? null;
}

function canonicalCuisine(cuisine: string): Cuisine | null {
  const key = (cuisine || "").trim().toLowerCase();
  return CUISINES.find((name) => name.toLowerCase() === key) ?? null;
}

export function getCuisineCoverage(city: string, cuisine: string): CuisineCoverage | null {
  const cityKey = canonicalCity(city);
  const cuisineKey = canonicalCuisine(cuisine);
  if (!cityKey || !cuisineKey) return null;
  return COVERAGE[cityKey][cuisineKey];
}

/** A city "has" a cuisine when it has at least one restaurant of that cuisine. */
export function isCuisineAvailable(city: string, cuisine: string): boolean {
  const coverage = getCuisineCoverage(city, cuisine);
  return Boolean(coverage && coverage.total > 0);
}

export function getAvailableCuisines(city: string): Cuisine[] {
  return CUISINES.filter((cuisine) => isCuisineAvailable(city, cuisine));
}

export function getUnavailableCuisines(city: string): Cuisine[] {
  return CUISINES.filter((cuisine) => !isCuisineAvailable(city, cuisine));
}
