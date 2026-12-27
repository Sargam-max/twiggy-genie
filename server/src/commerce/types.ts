export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

export interface User {
  id: string; email: string; name: string; diet: Diet; allergens: string[];
  budget: number; address: string; city: string; lat: number; lng: number;
}
export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}
/** Extra limits stated in a request or chat. They can only tighten the user's profile, never loosen it. */
export interface Restrictions {
  diet?: Diet; allergens?: string[]; max_total?: number; max_eta_minutes?: number;
}
