import type { Diet, Dish, Restrictions } from './types.ts';

const DIET_LABEL: Record<Diet, string> = { veg: 'vegetarian', jain: 'Jain', eggetarian: 'eggetarian', nonveg: 'non-veg' };
const STRICTNESS: Record<Diet, number> = { jain: 3, veg: 2, eggetarian: 1, nonveg: 0 };

export const strictestDiet = (a: Diet, b?: Diet | null): Diet => (b && STRICTNESS[b] > STRICTNESS[a] ? b : a);

export function dietAllows(diet: Diet, dish: Pick<Dish, 'veg_type' | 'jain_friendly'>): boolean {
  switch (diet) {
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg': return dish.veg_type === 'veg';
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'nonveg': return true;
  }
}

/** The one place that decides whether a person may be given a dish. Returns a reason, or null if safe. */
export function dishViolation(dish: Dish, diet: Diet, allergens: readonly string[]): { code: string; message: string } | null {
  const present = new Set(dish.allergens);
  if (dish.veg_type === 'egg') present.add('egg');
  const hit = allergens.filter((a) => present.has(a));
  if (hit.length) {
    return { code: 'ALLERGEN_BLOCKED', message: `${dish.name} contains ${hit.join(', ').replace('_', ' ')}, which you must avoid.` };
  }
  if (!dietAllows(diet, dish)) {
    return { code: 'DIET_BLOCKED', message: `${dish.name} is not allowed on a ${DIET_LABEL[diet]} diet.` };
  }
  return null;
}

export function effectiveRules(profile: { diet: Diet; allergens: string[] }, extra: Restrictions = {}) {
  return {
    diet: strictestDiet(profile.diet, extra.diet),
    allergens: [...new Set([...profile.allergens, ...(extra.allergens ?? [])])],
    max_total: extra.max_total,
    max_eta_minutes: extra.max_eta_minutes,
  };
}

/** Merge two restriction sets, keeping the tighter value of each. */
export function tighten(a: Restrictions = {}, b: Restrictions = {}): Restrictions {
  const min = (x?: number, y?: number) => (x == null ? y : y == null ? x : Math.min(x, y));
  const out: Restrictions = {};
  const diet = a.diet ? strictestDiet(a.diet, b.diet) : b.diet;
  const allergens = [...new Set([...(a.allergens ?? []), ...(b.allergens ?? [])])];
  if (diet) out.diet = diet;
  if (allergens.length) out.allergens = allergens;
  const total = min(a.max_total, b.max_total);
  const eta = min(a.max_eta_minutes, b.max_eta_minutes);
  if (total != null) out.max_total = total;
  if (eta != null) out.max_eta_minutes = eta;
  return out;
}
