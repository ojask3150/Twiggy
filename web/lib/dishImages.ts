export interface VisualStyle {
  bg: string;
  ink: string;
  emoji: string;
}

export interface CuisineVisual extends VisualStyle {
  image: string | null;
}

export interface DishVisual extends VisualStyle {
  image: string | null;
  slug: string | null;
}

/** Base dish name -> WebP slug in public/dishes. */
export const DISH_IMAGES: Record<string, string> = {
  "Egg Biryani": "egg-biryani",
  "Hyderabadi Chicken Biryani": "hyderabadi-chicken-biryani",
  "Mutton Biryani": "mutton-biryani",
  "Paneer Biryani": "paneer-biryani",
  "Veg Dum Biryani": "veg-dum-biryani",
  "Chilli Paneer": "chilli-paneer",
  "Egg Fried Rice": "egg-fried-rice",
  "Kung Pao Chicken": "kung-pao-chicken",
  "Schezwan Fried Rice": "schezwan-fried-rice",
  "Veg Hakka Noodles": "veg-hakka-noodles",
  "Veg Manchurian": "veg-manchurian",
  "Chocolate Brownie": "chocolate-brownie",
  "Fruit Custard": "fruit-custard",
  "Gulab Jamun": "gulab-jamun",
  "Peanut Chikki": "peanut-chikki",
  "Rasmalai": "rasmalai",
  "Grilled Chicken Bowl": "grilled-chicken-bowl",
  "Millet Khichdi": "millet-khichdi",
  "Paneer Tikka Salad": "paneer-tikka-salad",
  "Quinoa Salad": "quinoa-salad",
  "Sprouts Chaat": "sprouts-chaat",
  "Aloo Paratha": "aloo-paratha",
  "Butter Chicken": "butter-chicken",
  "Chole Bhature": "chole-bhature",
  "Dal Makhani": "dal-makhani",
  "Jeera Rice": "jeera-rice",
  "Kadai Paneer": "kadai-paneer",
  "Paneer Butter Masala": "paneer-butter-masala",
  "Rogan Josh": "rogan-josh",
  "Crab Masala": "crab-masala",
  "Fish Fry": "fish-fry",
  "Prawn Curry": "prawn-curry",
  "Veg Thali": "veg-thali",
  "Chettinad Chicken": "chettinad-chicken",
  "Idli Sambar": "idli-sambar",
  "Lemon Rice": "lemon-rice",
  "Masala Dosa": "masala-dosa",
  "Medu Vada": "medu-vada",
  "Mysore Masala Dosa": "mysore-masala-dosa",
  "Rava Upma": "rava-upma",
  "Bhel Puri": "bhel-puri",
  "Chicken Kathi Roll": "chicken-kathi-roll",
  "Dabeli": "dabeli",
  "Pani Puri": "pani-puri",
  "Pav Bhaji": "pav-bhaji",
  "Vada Pav": "vada-pav",
};

/**
 * Cuisine styling and restaurant-card imagery. The cuisine field is the only
 * input: never infer cuisine from a restaurant name.
 */
export const CUISINE_VISUALS: Record<string, CuisineVisual> = {
  Biryani: {
    bg: "#F7D8C8",
    ink: "#7A3B16",
    emoji: "🍛",
    image: "/dishes/hyderabadi-chicken-biryani.webp",
  },
  Chinese: {
    bg: "#F9DCD4",
    ink: "#7A2B1D",
    emoji: "🥡",
    image: "/dishes/veg-hakka-noodles.webp",
  },
  Desserts: {
    bg: "#E9E2F7",
    ink: "#4B3B7A",
    emoji: "🍮",
    image: "/dishes/gulab-jamun.webp",
  },
  Healthy: {
    bg: "#DDEBDD",
    ink: "#2F5B3A",
    emoji: "🥗",
    image: "/dishes/quinoa-salad.webp",
  },
  "North Indian": {
    bg: "#FFE4CF",
    ink: "#7A3B16",
    emoji: "🫓",
    image: "/dishes/butter-chicken.webp",
  },
  Seafood: {
    bg: "#DCEAF7",
    ink: "#244E72",
    emoji: "🦐",
    image: "/dishes/prawn-curry.webp",
  },
  "South Indian": {
    bg: "#FFF0C9",
    ink: "#6A4A00",
    emoji: "🥘",
    image: "/dishes/masala-dosa.webp",
  },
  "Street Food": {
    bg: "#F9DCD4",
    ink: "#7A2B1D",
    emoji: "🥙",
    image: "/dishes/pav-bhaji.webp",
  },
};

export const DEFAULT_VISUAL: CuisineVisual = {
  bg: "#FFF0C9",
  ink: "#6A4A00",
  emoji: "🍽️",
  image: null,
};

const VARIANT_SUFFIX = /\s*\((?:Regular|Large|Special|Combo|Coastal)\)\s*$/i;

export function baseDishName(name: string): string {
  return name.trim().replace(VARIANT_SUFFIX, "").trim();
}

export function normalizeCuisine(cuisine: string | null | undefined): string | null {
  const value = cuisine?.trim();
  if (!value) return null;
  const exact = Object.keys(CUISINE_VISUALS).find(
    (key) => key.toLowerCase() === value.toLowerCase(),
  );
  return exact ?? null;
}

export function cuisineVisual(cuisine: string | null | undefined): CuisineVisual {
  const key = normalizeCuisine(cuisine);
  return key ? CUISINE_VISUALS[key] : DEFAULT_VISUAL;
}

export function restaurantVisual(cuisine: string | null | undefined): CuisineVisual {
  return cuisineVisual(cuisine);
}

export function dishVisual(name: string, cuisine?: string | null): DishVisual {
  const base = baseDishName(name);
  const slug = DISH_IMAGES[base] ?? null;
  const style = cuisineVisual(cuisine);
  return {
    ...style,
    slug,
    image: slug ? `/dishes/${slug}.webp` : null,
  };
}
