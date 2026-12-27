import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.ts';
import { addToCart, viewCart } from './cart.ts';
import { getMenu, getRestaurant } from './catalog.ts';
import { DomainError } from './errors.ts';
import { isAcceptingOrders } from './geo.ts';
import { ALLERGENS, DIETS, type User } from './types.ts';

export const guestSchema = z.object({
  name: z.string().trim().min(1).max(30),
  diet: z.enum(DIETS),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
});

export async function createGroupLink(db: Db, user: User, restaurantId?: string) {
  const id = restaurantId ?? (await viewCart(db, user)).restaurant_id;
  if (!id) throw new DomainError('EMPTY_CART', 'Add something first, so friends know which restaurant you chose.');
  const r = await getRestaurant(db, id);
  if (!isAcceptingOrders(r) || r.city !== user.city) throw new DomainError('RESTAURANT_CLOSED', 'That restaurant cannot take your order.');
  const token = randomBytes(18).toString('base64url');
  await db.query(`INSERT INTO group_links VALUES ($1,$2,$3, now() + interval '1 hour')`, [token, user.id, r.id]);
  return token;
}

async function resolve(db: Db, token: string) {
  const [link] = await db.query<{ user_id: string; restaurant_id: string }>(
    'SELECT user_id, restaurant_id FROM group_links WHERE token=$1 AND expires_at > now()', [token],
  );
  if (!link) throw new DomainError('LINK_EXPIRED', 'This group link is invalid or has expired.', 404);
  const [host] = await db.query<User>('SELECT * FROM users WHERE id=$1', [link.user_id]);
  return { host, restaurantId: link.restaurant_id };
}

/** What a friend may see: the menu filtered for their own diet, and only the items they added. */
export async function groupView(db: Db, token: string, guestInput: unknown) {
  const guest = guestSchema.parse(guestInput);
  const { host, restaurantId } = await resolve(db, token);
  const menu = await getMenu(db, { ...host, diet: guest.diet, allergens: guest.allergens }, restaurantId);
  const cart = await viewCart(db, host);
  return {
    host_name: host.name, restaurant_name: menu.restaurant.name, dishes: menu.dishes,
    hidden_for_safety: menu.hidden_for_safety,
    my_items: cart.items.filter((i) => i.added_by === guest.name),
  };
}

export async function groupAdd(db: Db, token: string, body: unknown) {
  const { guest, dish_id, quantity } = z
    .object({ guest: guestSchema, dish_id: z.string(), quantity: z.number().int().min(0).max(10) })
    .parse(body);
  const { host, restaurantId } = await resolve(db, token);
  const menu = await getMenu(db, host, restaurantId, { include_blocked: true });
  if (!menu.dishes.some((d) => d.id === dish_id)) throw new DomainError('DISH_NOT_FOUND', 'Not on this menu.', 404);
  await addToCart(db, host, { dish_id, quantity, mode: 'set' }, guest);
  return groupView(db, token, guest);
}
