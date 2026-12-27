import { EventEmitter } from 'node:events';
import { config } from '../config.ts';
import type { Db } from '../db.ts';
import { DomainError } from './errors.ts';
import { safeText } from './sanitize.ts';
import type { User } from './types.ts';

export const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

const SELECT = `SELECT o.id AS order_id, o.user_id, o.status, o.items, o.total, o.eta_minutes, o.created_at,
  r.id AS restaurant_id, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id`;

const present = ({ user_id: _, ...o }: any) => ({
  ...o, restaurant_name: safeText(o.restaurant_name), created_at: new Date(o.created_at).toISOString(),
});

export async function listOrders(db: Db, user: User, limit = 10) {
  const rows = await db.query(`${SELECT} WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT $2`, [user.id, limit]);
  return rows.map(present);
}

export async function trackOrder(db: Db, user: User, orderId?: string) {
  const [row] = orderId
    ? await db.query(`${SELECT} WHERE o.user_id=$1 AND o.id=$2`, [user.id, orderId])
    : await db.query(`${SELECT} WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT 1`, [user.id]);
  if (!row) throw new DomainError('ORDER_NOT_FOUND', 'No such order.', 404);
  return present(row);
}

export async function cancelOrder(db: Db, user: User, orderId: string) {
  const rows = await db.query(
    `UPDATE orders SET status='CANCELLED', status_at=now()
     WHERE id=$1 AND user_id=$2 AND status IN ('PLACED','ACCEPTED') RETURNING id`, [orderId, user.id],
  );
  const order = await trackOrder(db, user, orderId);
  if (!rows.length) {
    throw new DomainError('CANNOT_CANCEL', `Order is ${order.status}; it can only be cancelled before preparation starts.`);
  }
  orderEvents.emit('status', { user_id: user.id, order });
  return order;
}

/** Moves every live order one step along the lifecycle once it has spent SIM_STEP_SECONDS in its state. */
export async function tickSimulator(db: Db, stepSeconds = config.simStepSeconds) {
  for (let i = LIFECYCLE.length - 2; i >= 0; i--) {
    const moved = await db.query<{ id: string; user_id: string }>(
      `UPDATE orders SET status=$2, status_at=now()
       WHERE status=$1 AND status_at <= now() - make_interval(secs => $3) RETURNING id, user_id`,
      [LIFECYCLE[i], LIFECYCLE[i + 1], stepSeconds],
    );
    for (const m of moved) {
      const [row] = await db.query(`${SELECT} WHERE o.id=$1`, [m.id]);
      orderEvents.emit('status', { user_id: m.user_id, order: present(row) });
    }
  }
}

export function startSimulator(db: Db) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tickSimulator(db); } catch (e) { console.error('simulator', e); } finally { busy = false; }
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}

/** Preference memory: the dishes this user orders most, per restaurant. */
export async function usuals(db: Db, user: User) {
  return db.query<{ restaurant_id: string; restaurant_name: string; dish_id: string; name: string; times: number }>(
    `SELECT o.restaurant_id, r.name AS restaurant_name, i->>'dish_id' AS dish_id, i->>'name' AS name, count(*)::int AS times
     FROM orders o JOIN restaurants r ON r.id=o.restaurant_id, jsonb_array_elements(o.items) i
     WHERE o.user_id=$1 AND o.status <> 'CANCELLED' AND i->>'added_by' IS NULL
     GROUP BY 1,2,3,4 ORDER BY times DESC, max(o.created_at) DESC LIMIT 15`, [user.id],
  );
}
