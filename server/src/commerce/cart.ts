import { createHash, randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import type { Db, Queryable } from '../db.ts';
import { DomainError } from './errors.ts';
import { distanceKm, etaMinutes, isAcceptingOrders } from './geo.ts';
import { dishViolation, effectiveRules, tighten } from './guardrails.ts';
import { safeText } from './sanitize.ts';
import type { Diet, Dish, Restaurant, Restrictions, User } from './types.ts';

export interface Guest { name: string; diet: Diet; allergens: string[] }
type Row = Dish & { qty: number; added_by: string; guest_diet: Diet | null; guest_allergens: string[] };

async function load(q: Queryable, userId: string) {
  const [cart] = await q.query<{ restaurant_id: string | null; restrictions: Restrictions }>(
    'SELECT restaurant_id, restrictions FROM carts WHERE user_id=$1', [userId],
  );
  const rows = await q.query<Row>(
    `SELECT d.*, c.qty, c.added_by, c.guest_diet, c.guest_allergens FROM cart_items c
     JOIN dishes d ON d.id=c.dish_id WHERE c.user_id=$1 ORDER BY c.added_by, d.id`, [userId],
  );
  const restaurant = cart?.restaurant_id && rows.length
    ? (await q.query<Restaurant>('SELECT * FROM restaurants WHERE id=$1', [cart.restaurant_id]))[0]
    : null;
  return { restrictions: cart?.restrictions ?? {}, rows, restaurant };
}

function view(user: User, c: Awaited<ReturnType<typeof load>>) {
  const items = c.rows.map((d) => ({
    dish_id: d.id, name: d.name, quantity: d.qty, unit_price: d.price, line_total: d.price * d.qty,
    veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens, added_by: d.added_by || null,
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const km = c.restaurant ? distanceKm(c.restaurant.lat, c.restaurant.lng, user.lat, user.lng) : 0;
  return {
    restaurant_id: c.restaurant?.id ?? null,
    restaurant_name: c.restaurant ? safeText(c.restaurant.name) : null,
    items, total,
    eta_minutes: c.rows.length ? etaMinutes(Math.max(...c.rows.map((d) => d.prep_minutes)), km) : null,
    restrictions: c.restrictions,
  };
}
export type CartView = ReturnType<typeof view>;

export const viewCart = async (db: Db, user: User) => view(user, await load(db, user.id));

async function saveRestrictions(q: Queryable, userId: string, r: Restrictions) {
  await q.query(
    `INSERT INTO carts (user_id, restrictions) VALUES ($1,$2)
     ON CONFLICT (user_id) DO UPDATE SET restrictions=$2`, [userId, JSON.stringify(r)],
  );
}

/** For the trusted Genie server only (never a model tool): replaces limits with what the user last said. */
export const setCartRestrictions = (db: Queryable, userId: string, r: Restrictions) => saveRestrictions(db, userId, tighten({}, r));

export async function clearCart(db: Queryable, userId: string) {
  await db.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  await db.query('DELETE FROM carts WHERE user_id=$1', [userId]);
}

export interface AddInput extends Restrictions {
  dish_id: string; quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean;
}

export async function addToCart(db: Db, user: User, input: AddInput, guest?: Guest): Promise<CartView> {
  const quantity = input.quantity ?? 1;
  const mode = input.mode ?? 'add';
  const addedBy = guest?.name ?? '';
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50 || (mode === 'add' && quantity === 0)) {
    throw new DomainError('BAD_QUANTITY', 'Quantity must be between 1 and 50 (0 with mode "set" removes the dish).');
  }
  return db.tx(async (q) => {
    const [dish] = await q.query<Dish>('SELECT * FROM dishes WHERE id=$1', [input.dish_id]);
    if (!dish) throw new DomainError('DISH_NOT_FOUND', `No dish with id ${input.dish_id}.`, 404);
    let cart = await load(q, user.id);

    if (mode === 'set' && quantity === 0) {
      await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3', [user.id, dish.id, addedBy]);
      const left = await load(q, user.id);
      // An emptied cart starts fresh, including any limits saved with it.
      if (!left.rows.length) await clearCart(q, user.id);
      return view(user, await load(q, user.id));
    }

    const [restaurant] = await q.query<Restaurant>('SELECT * FROM restaurants WHERE id=$1', [dish.restaurant_id]);
    if (!isAcceptingOrders(restaurant)) {
      throw new DomainError('RESTAURANT_CLOSED', `${safeText(restaurant.name)} is closed and cannot take orders.`);
    }
    if (restaurant.city !== user.city) {
      throw new DomainError('NOT_DELIVERABLE', `${safeText(restaurant.name)} is in ${restaurant.city}; you are in ${user.city}.`);
    }

    // Restrictions stick to the cart and only ever tighten until it is emptied or ordered.
    const extra = guest ? cart.restrictions : tighten(cart.restrictions, input);
    const rules = guest
      ? effectiveRules(guest, { max_total: extra.max_total })
      : effectiveRules(user, extra);
    const violation = dishViolation(dish, rules.diet, rules.allergens);
    if (violation) throw new DomainError(violation.code, violation.message);
    if (!guest) {
      const clash = cart.rows.find((r) => !r.added_by && dishViolation(r, rules.diet, rules.allergens));
      if (clash) {
        throw new DomainError('CART_CONFLICT', `${clash.name} in your cart breaks the new restriction. Remove it first.`);
      }
    }

    if (cart.restaurant && cart.restaurant.id !== restaurant.id) {
      if (!input.replace_cart || guest) {
        throw new DomainError('DIFFERENT_RESTAURANT',
          `Your cart has items from ${safeText(cart.restaurant.name)}. One order can use only one restaurant; pass replace_cart=true to start over.`);
      }
      await q.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
      cart = { ...cart, rows: [] };
    }

    const current = cart.rows.find((r) => r.id === dish.id && r.added_by === addedBy)?.qty ?? 0;
    const next = mode === 'add' ? current + quantity : quantity;
    if (next > 50) throw new DomainError('BAD_QUANTITY', 'At most 50 of one dish per order.');
    const total = cart.rows.reduce((s, r) => s + r.price * r.qty, 0) + dish.price * (next - current);
    if (rules.max_total != null && total > rules.max_total) {
      throw new DomainError('OVER_BUDGET', `That would make ₹${total}, above your limit of ₹${rules.max_total}.`);
    }

    await saveRestrictions(q, user.id, extra);
    await q.query('UPDATE carts SET restaurant_id=$2 WHERE user_id=$1', [user.id, restaurant.id]);
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, added_by, qty, guest_diet, guest_allergens)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET qty=$4, guest_diet=$5, guest_allergens=$6`,
      [user.id, dish.id, addedBy, next, guest?.diet ?? null, guest?.allergens ?? []],
    );
    return view(user, await load(q, user.id));
  });
}

/** Changes to any of these after a preview invalidate its confirmation id. */
function cartHash(user: User, c: CartView) {
  return createHash('sha256')
    .update(JSON.stringify([c.restaurant_id, c.items.map((i) => [i.dish_id, i.quantity, i.unit_price, i.added_by]),
      c.total, user.address, user.diet, [...user.allergens].sort(), c.restrictions]))
    .digest('hex');
}

/** Every rule that must hold at both preview and order time. */
async function checkOrderable(q: Queryable, user: User, extra?: Restrictions) {
  const cart = await load(q, user.id);
  if (!cart.rows.length || !cart.restaurant) throw new DomainError('EMPTY_CART', 'Your cart is empty.');
  if (!isAcceptingOrders(cart.restaurant)) {
    throw new DomainError('RESTAURANT_CLOSED', `${safeText(cart.restaurant.name)} is closed and cannot take orders.`);
  }
  if (cart.restaurant.city !== user.city) throw new DomainError('NOT_DELIVERABLE', 'This restaurant does not deliver to you.');
  cart.restrictions = tighten(cart.restrictions, extra);
  const own = effectiveRules(user, cart.restrictions);
  for (const row of cart.rows) {
    const who = row.added_by ? effectiveRules({ diet: row.guest_diet ?? 'nonveg', allergens: row.guest_allergens }) : own;
    const violation = dishViolation(row, who.diet, who.allergens);
    if (violation) throw new DomainError(violation.code, violation.message);
  }
  const v = view(user, cart);
  if (own.max_total != null && v.total > own.max_total) {
    throw new DomainError('OVER_BUDGET', `The total ₹${v.total} is above your limit of ₹${own.max_total}.`);
  }
  if (own.max_eta_minutes != null && v.eta_minutes! > own.max_eta_minutes) {
    throw new DomainError('TOO_SLOW', `This would take ${v.eta_minutes} minutes; you asked for ${own.max_eta_minutes}.`);
  }
  return v;
}

export async function previewOrder(db: Db, user: User, extra?: Restrictions) {
  return db.tx(async (q) => {
    const cart = await checkOrderable(q, user, extra);
    await saveRestrictions(q, user.id, cart.restrictions);
    const id = `cnf_${randomUUID()}`;
    // Only the newest preview can be used.
    await q.query('DELETE FROM confirmations WHERE user_id=$1 AND used_at IS NULL', [user.id]);
    const [{ expires_at }] = await q.query<{ expires_at: Date }>(
      `INSERT INTO confirmations (id, user_id, cart_hash, total, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING expires_at`,
      [id, user.id, cartHash(user, cart), cart.total, config.confirmationTtlSeconds],
    );
    const high = cart.total > config.highValueThreshold;
    const warnings: string[] = [];
    if (cart.total > user.budget) warnings.push(`₹${cart.total} is above your usual budget of ₹${user.budget}.`);
    if (high) {
      warnings.push(`This order is above ₹${config.highValueThreshold}. Ask the user to confirm the amount again, then call place_order with confirm_high_value_total=${cart.total}.`);
    }
    return {
      confirmation_id: id, expires_at: new Date(expires_at).toISOString(), delivery_address: user.address,
      requires_high_value_confirmation: high, warnings, ...cart,
    };
  });
}

export async function placeOrder(db: Db, user: User, confirmationId: string, confirmHighValueTotal?: number) {
  return db.tx(async (q) => {
    const [c] = await q.query<{ cart_hash: string; total: number; used_at: Date | null; expired: boolean }>(
      `SELECT cart_hash, total, used_at, expires_at <= now() AS expired FROM confirmations
       WHERE id=$1 AND user_id=$2 FOR UPDATE`, [confirmationId, user.id],
    );
    if (!c) throw new DomainError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order first.');
    if (c.used_at) throw new DomainError('CONFIRMATION_USED', 'This confirmation was already used.');
    if (c.expired) throw new DomainError('CONFIRMATION_EXPIRED', 'This confirmation expired. Preview the order again.');
    const cart = await checkOrderable(q, user);
    if (cartHash(user, cart) !== c.cart_hash) {
      throw new DomainError('CART_CHANGED', 'The cart or profile changed since the preview. Preview the order again.');
    }
    if (cart.total > config.highValueThreshold && confirmHighValueTotal !== cart.total) {
      throw new DomainError('HIGH_VALUE_CONFIRMATION_REQUIRED',
        `₹${cart.total} is above ₹${config.highValueThreshold}. Ask the user again, then pass confirm_high_value_total=${cart.total}.`);
    }
    await q.query('UPDATE confirmations SET used_at=now() WHERE id=$1', [confirmationId]);
    const id = `ord_${randomUUID().slice(0, 12)}`;
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, status, items, total, address, eta_minutes)
       VALUES ($1,$2,$3,$4,'PLACED',$5,$6,$7,$8)`,
      [id, user.id, cart.restaurant_id, confirmationId, JSON.stringify(cart.items), cart.total, user.address, cart.eta_minutes],
    );
    await clearCart(q, user.id);
    return {
      order_id: id, status: 'PLACED' as const, restaurant_name: cart.restaurant_name!, items: cart.items,
      total: cart.total, eta_minutes: cart.eta_minutes!,
    };
  });
}
