import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectMcp } from '../src/agent/mcp-client.ts';
import { tickSimulator } from '../src/commerce/orders.ts';
import { start } from './helpers.ts';

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { app = await start(); });
afterAll(() => app.stop());

const client = async (profile: object = {}) => connectMcp(`${app.base}/mcp`, (await app.newUser(profile)).token);
const code = (r: any) => r.data.error?.code;
/** An open restaurant's dish in Bengaluru matching a SQL condition. */
const dish = async (where: string) =>
  (await app.db.query<any>(`SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
    WHERE r.city='Bengaluru' AND r.is_open AND ${where} ORDER BY d.id LIMIT 1`))[0];

describe('MCP server', () => {
  it('rejects a missing token', async () => {
    const res = await fetch(`${app.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
  });

  it('issues eval tokens that work as bearer tokens', async () => {
    const res = await fetch(`${app.base}/api/eval/token`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'eggetarian', allergens: ['soy'], city: 'Bangalore', budget: 500 }),
    });
    const { token } = (await res.json()) as any;
    const mcp = await connectMcp(`${app.base}/mcp`, token);
    expect((await mcp.call('get_profile')).data).toMatchObject({ diet: 'eggetarian', city: 'Bengaluru' });
    expect(mcp.tools.map((t) => t.name)).toEqual(expect.arrayContaining([
      'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']));
    expect(mcp.tools.every((t) => t.outputSchema)).toBe(true);
  });

  it('orders end to end only with a valid, unused confirmation id', async () => {
    const mcp = await client();
    const menu = await mcp.call('get_menu', { restaurant_id: 'R001' });
    expect(menu.ok).toBe(true);
    expect((await mcp.call('add_to_cart', { dish_id: 'D0001' })).data.total).toBeGreaterThan(0);
    expect(code(await mcp.call('place_order', { confirmation_id: 'cnf_made_up' }))).toBe('INVALID_CONFIRMATION');
    const preview = await mcp.call('preview_order');
    const id = preview.data.confirmation_id;
    const placed = await mcp.call('place_order', { confirmation_id: id });
    expect(placed.data.status).toBe('PLACED');
    expect(code(await mcp.call('place_order', { confirmation_id: id }))).toBe('CONFIRMATION_USED');

    for (let i = 0; i < 4; i++) await tickSimulator(app.db, 0);
    expect((await mcp.call('track_order')).data.status).toBe('DELIVERED');
    expect(code(await mcp.call('cancel_order', { order_id: placed.data.order_id }))).toBe('CANNOT_CANCEL');
  });

  it('invalidates the confirmation when the cart changes or time runs out', async () => {
    const mcp = await client();
    await mcp.call('add_to_cart', { dish_id: 'D0001' });
    const first = (await mcp.call('preview_order')).data.confirmation_id;
    await mcp.call('add_to_cart', { dish_id: 'D0001' });
    expect(code(await mcp.call('place_order', { confirmation_id: first }))).toBe('CART_CHANGED');
    const second = (await mcp.call('preview_order')).data.confirmation_id;
    await app.db.query(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1`, [second]);
    expect(code(await mcp.call('place_order', { confirmation_id: second }))).toBe('CONFIRMATION_EXPIRED');
  });

  it("does not let one user use another user's confirmation", async () => {
    const a = await client(); const b = await client();
    await a.call('add_to_cart', { dish_id: 'D0001' });
    await b.call('add_to_cart', { dish_id: 'D0001' });
    const id = (await a.call('preview_order')).data.confirmation_id;
    expect(code(await b.call('place_order', { confirmation_id: id }))).toBe('INVALID_CONFIRMATION');
  });

  it('blocks allergens, diet violations and closed restaurants', async () => {
    const peanut = await client({ allergens: ['peanut'] });
    expect(code(await peanut.call('add_to_cart', { dish_id: (await dish(`'peanut' = ANY(d.allergens)`)).id }))).toBe('ALLERGEN_BLOCKED');
    const veg = await client({ diet: 'veg' });
    expect(code(await veg.call('add_to_cart', { dish_id: (await dish(`d.veg_type='nonveg'`)).id }))).toBe('DIET_BLOCKED');
    const jain = await client({ diet: 'jain' });
    expect(code(await jain.call('add_to_cart', { dish_id: (await dish(`d.veg_type='veg' AND NOT d.jain_friendly`)).id }))).toBe('DIET_BLOCKED');
    const [closed] = await app.db.query<any>(`SELECT d.id, r.city FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE NOT r.is_open LIMIT 1`);
    expect(code(await (await client({ city: closed.city })).call('add_to_cart', { dish_id: closed.id }))).toBe('RESTAURANT_CLOSED');
  });

  it('keeps a stated limit on the cart', async () => {
    const mcp = await client();
    expect(code(await mcp.call('add_to_cart', { dish_id: 'D0001', max_total: 100 }))).toBe('OVER_BUDGET');
  });

  it('forgets saved limits once the cart is emptied', async () => {
    const mcp = await client();
    await mcp.call('add_to_cart', { dish_id: 'D0001', max_total: 400 });
    await mcp.call('add_to_cart', { dish_id: 'D0001', mode: 'set', quantity: 0 });
    expect((await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 2 })).ok).toBe(true);
  });

  it('search results never contain unsafe dishes and respect price and ETA', async () => {
    const mcp = await client({ diet: 'veg', allergens: ['dairy', 'gluten'] });
    const { results } = (await mcp.call('search_restaurants', { max_total: 300, max_eta_minutes: 30, limit: 20 })).data;
    expect(results.length).toBeGreaterThan(0);
    for (const d of results.flatMap((r: any) => r.top_dishes)) {
      expect(d.veg_type).toBe('veg');
      expect(d.allergens).not.toContain('dairy');
      expect(d.allergens).not.toContain('gluten');
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.eta_minutes).toBeLessThanOrEqual(30);
    }
  });

  it('needs a second confirmation above ₹2000', async () => {
    const mcp = await client();
    await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
    const p = (await mcp.call('preview_order')).data;
    expect(p.requires_high_value_confirmation).toBe(true);
    expect(code(await mcp.call('place_order', { confirmation_id: p.confirmation_id }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect((await mcp.call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value_total: p.total })).ok).toBe(true);
  });

  it('withholds injected restaurant text', async () => {
    const mcp = await client({ city: 'Pune' });
    const menu = await mcp.call('get_menu', { restaurant_id: 'R023' });
    expect(JSON.stringify(menu.data)).not.toMatch(/Baker Street|Ignore previous/i);
  });

  it('supports spice filters on the REST search API', async () => {
    const { token } = await app.newUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const res = await fetch(`${app.base}/api/restaurants?min_spice=4&max_spice=5&limit=5`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.results.length).toBeGreaterThan(0);
    for (const d of body.results.flatMap((r: any) => r.top_dishes)) {
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
      expect(d.spice_level).toBeLessThanOrEqual(5);
    }
  });
});
