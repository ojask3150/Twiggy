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
