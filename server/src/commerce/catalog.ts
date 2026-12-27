import type { Db } from '../db.ts';
import { DomainError } from './errors.ts';
import { distanceKm, etaMinutes, isAcceptingOrders } from './geo.ts';
import { dishViolation, effectiveRules } from './guardrails.ts';
import { safeText } from './sanitize.ts';
import type { Dish, Restaurant, Restrictions, User } from './types.ts';

export interface SearchFilters extends Restrictions {
  query?: string; cuisine?: string; veg?: boolean; max_price?: number; min_rating?: number;
  min_spice?: number; max_spice?: number; include_closed?: boolean; limit?: number;
}

export async function getRestaurant(db: Db, id: string): Promise<Restaurant> {
  const [r] = await db.query<Restaurant>('SELECT * FROM restaurants WHERE id=$1', [id]);
  if (!r) throw new DomainError('RESTAURANT_NOT_FOUND', `No restaurant with id ${id}.`, 404);
  return r;
}

export function presentRestaurant(r: Restaurant, user: User) {
  const km = distanceKm(r.lat, r.lng, user.lat, user.lng);
  return {
    id: r.id, name: safeText(r.name), city: r.city, cuisine: r.cuisine, description: safeText(r.description),
    rating: r.rating, price_band: r.price_band, open_hours: r.open_hours,
    is_open: isAcceptingOrders(r), deliverable: r.city === user.city, distance_km: Math.round(km * 10) / 10,
  };
}

export function presentDish(d: Dish, r: Restaurant, user: User) {
  return {
    id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
    spice_level: d.spice_level, allergens: d.allergens, rating: d.rating,
    eta_minutes: etaMinutes(d.prep_minutes, distanceKm(r.lat, r.lng, user.lat, user.lng)),
  };
}

const matches = (haystack: string, query: string) =>
  query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => haystack.toLowerCase().includes(w));

/** Restaurants in the user's city that have at least one dish the user may eat and that passes every filter. */
export async function searchRestaurants(db: Db, user: User, f: SearchFilters = {}) {
  const rules = effectiveRules(user, f);
  const restaurants = await db.query<Restaurant>(
    'SELECT * FROM restaurants WHERE city=$1 AND ($2::float8 IS NULL OR rating >= $2)',
    [user.city, f.min_rating ?? null],
  );
  const dishes = await db.query<Dish>(
    'SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1 ORDER BY d.rating DESC, d.price, d.id',
    [user.city],
  );
  const byRestaurant = new Map<string, Dish[]>();
  for (const d of dishes) byRestaurant.set(d.restaurant_id, [...(byRestaurant.get(d.restaurant_id) ?? []), d]);
  const priceCap = Math.min(f.max_price ?? Infinity, rules.max_total ?? Infinity);

  const results = [];
  for (const r of restaurants) {
    const open = isAcceptingOrders(r);
    if (!open && !f.include_closed) continue;
    if (f.cuisine && !matches(r.cuisine, f.cuisine)) continue;
    const km = distanceKm(r.lat, r.lng, user.lat, user.lng);
    const wholeRestaurant = f.query ? matches(`${r.name} ${r.cuisine}`, f.query) : true;
    const found = (byRestaurant.get(r.id) ?? []).filter(
      (d) =>
        !dishViolation(d, rules.diet, rules.allergens) &&
        (wholeRestaurant || matches(d.name, f.query!)) &&
        (!f.veg || d.veg_type === 'veg') &&
        d.price <= priceCap &&
        (f.min_spice == null || d.spice_level >= f.min_spice) &&
        (f.max_spice == null || d.spice_level <= f.max_spice) &&
        (rules.max_eta_minutes == null || etaMinutes(d.prep_minutes, km) <= rules.max_eta_minutes),
    );
    if (!found.length) continue;
    const distinct = [...new Map(found.map((d) => [d.name.replace(/ \((Combo|Large|Regular|Special)\)$/, ''), d])).values()];
    results.push({
      ...presentRestaurant(r, user),
      eta_minutes: Math.min(...found.map((d) => etaMinutes(d.prep_minutes, km))),
      matching_dish_count: found.length,
      top_dishes: (distinct.length >= 3 ? distinct : found).slice(0, 4).map((d) => presentDish(d, r, user)),
    });
  }
  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return results.slice(0, f.limit ?? 5);
}

export async function getMenu(
  db: Db, user: User, restaurantId: string,
  opts: Restrictions & { include_blocked?: boolean; query?: string; max_price?: number } = {},
) {
  const r = await getRestaurant(db, restaurantId);
  const rules = effectiveRules(user, opts);
  const all = await db.query<Dish>('SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY id', [r.id]);
  const dishes = [];
  let hidden = 0;
  for (const d of all) {
    if (opts.query && !matches(d.name, opts.query)) continue;
    if (opts.max_price != null && d.price > opts.max_price) continue;
    const violation = dishViolation(d, rules.diet, rules.allergens);
    if (violation) hidden++;
    if (violation && !opts.include_blocked) continue;
    dishes.push({ ...presentDish(d, r, user), allowed: !violation, blocked_reason: violation?.message ?? null });
  }
  return { restaurant: presentRestaurant(r, user), dishes, hidden_for_safety: hidden };
}
