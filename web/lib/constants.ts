import type { Allergen, City, Diet } from "./types";

export interface Option<T extends string> {
  value: T;
  label: string;
}

export const DIETS: ReadonlyArray<Option<Diet>> = [
  { value: "veg", label: "Veg" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
];

export const ALLERGENS: ReadonlyArray<Option<Allergen>> = [
  { value: "dairy", label: "Dairy" },
  { value: "egg", label: "Egg" },
  { value: "gluten", label: "Gluten" },
  { value: "peanut", label: "Peanut" },
  { value: "shellfish", label: "Shellfish" },
  { value: "soy", label: "Soy" },
  { value: "tree_nut", label: "Tree nut" },
];

export const CITIES: ReadonlyArray<City> = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
];

export const CITY_COORDS: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Pune: { lat: 18.5116, lng: 73.8745 },
};

export const CUISINES = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;

export type Cuisine = (typeof CUISINES)[number];

export const CUISINE_EMOJI: Record<Cuisine, string> = {
  Biryani: "🍛",
  Chinese: "🥡",
  Desserts: "🍮",
  Healthy: "🥗",
  "North Indian": "🍲",
  Seafood: "🦐",
  "South Indian": "🥘",
  "Street Food": "🥙",
};

export interface HeroDishChoice {
  id: string;
  name: string;
  cuisine: Cuisine;
  image: string;
  tag: string;
  className: "food-card-main" | "food-card-side" | "food-card-sweet";
}

export const HERO_DISHES: ReadonlyArray<HeroDishChoice> = [
  {
    id: "hero-biryani",
    name: "Hyderabadi Chicken Biryani",
    cuisine: "Biryani",
    image: "/dishes/hyderabadi-chicken-biryani.webp",
    tag: "Biryani",
    className: "food-card-main",
  },
  {
    id: "hero-dosa",
    name: "Masala Dosa",
    cuisine: "South Indian",
    image: "/dishes/masala-dosa.webp",
    tag: "Masala dosa",
    className: "food-card-side",
  },
  {
    id: "hero-jamun",
    name: "Gulab Jamun",
    cuisine: "Desserts",
    image: "/dishes/gulab-jamun.webp",
    tag: "Gulab jamun",
    className: "food-card-sweet",
  },
];

export const MAX_MESSAGE_CHARS = 2000;

export const SUGGESTIONS: ReadonlyArray<string> = [
  "Something spicy and veg under ₹300",
  "Biryani for one, no peanuts",
  "A light dinner under 30 minutes",
];

export const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Reading the menu",
  add_to_cart: "Adding to your cart",
  view_cart: "Checking your cart",
  preview_order: "Building your order preview",
  place_order: "Placing your order",
  track_order: "Tracking your order",
  cancel_order: "Cancelling your order",
};

export function dietLabel(value: string): string {
  return DIETS.find((item) => item.value === value)?.label ?? value;
}

export function allergenLabel(value: string): string {
  return ALLERGENS.find((item) => item.value === value)?.label ?? value;
}
