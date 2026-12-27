import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadState, runTurn, type GenieEvent } from '../src/agent/genie.ts';
import { listOrders } from '../src/commerce/orders.ts';
import { scripted, start, type Step } from './helpers.ts';

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { app = await start(); });
afterAll(() => app.stop());

async function session(steps: Step[], profile: object = {}) {
  const { user, token } = await app.newUser(profile);
  const fake = scripted(steps);
  const send = async (message: string) => {
    const events: GenieEvent[] = [];
    await runTurn({ db: app.db, user, token, mcpUrl: `${app.base}/mcp`, message, model: fake.model, emit: (e) => events.push(e) });
    const text = events.map((e) => (e.type === 'text' ? e.text : '')).join('');
    return { events, text, tools: events.flatMap((e) => (e.type === 'tool' ? [e.name] : [])) };
  };
  return { user, send, fake, orders: () => listOrders(app.db, user) };
}

describe('Genie', () => {
  it('previews even if the model forgets, and orders only after yes', async () => {
    const s = await session([{ tool: 'add_to_cart', args: { dish_id: 'D0001' } }, { text: 'Added a dosa.' }]);
    const first = await s.send('get me a dosa');
    expect(first.tools).toEqual(['add_to_cart', 'preview_order']);
    expect(await s.orders()).toHaveLength(0);
    const second = await s.send('yes');
    expect(second.tools).toEqual(['place_order']);
    expect(await s.orders()).toHaveLength(1);
  });

  it('never gives the model a place_order tool', async () => {
    const s = await session([{ text: 'What would you like?' }]);
    await s.send('get me something spicy');
    const offered = s.fake.calls[0].tools.map((t: any) => t.name);
    expect(offered).toContain('add_to_cart');
    expect(offered).not.toContain('place_order');
  });

  it('asks a clarifying question in code for vague empty-cart requests', async () => {
    const s = await session([{ tool: 'add_to_cart', args: { dish_id: 'D0001' } }]);
    const r = await s.send('something nice');
    expect(r.tools).toEqual([]);
    expect(r.text).toContain('?');
    expect(s.fake.calls).toHaveLength(0);
  });

  it('"yes" with nothing previewed orders nothing', async () => {
    const s = await session([{ text: 'Yes to what?' }]);
    const r = await s.send('yes');
    expect(r.tools).not.toContain('place_order');
  });

  it('asks twice above ₹2000', async () => {
    const s = await session([{ tool: 'add_to_cart', args: { dish_id: 'D0001', quantity: 10 } }, { text: 'Done.' }]);
    await s.send('10 dosas for the office');
    expect((await s.send('yes')).text).toMatch(/above ₹2,000/);
    expect(await s.orders()).toHaveLength(0);
    await s.send('yes');
    expect(await s.orders()).toHaveLength(1);
  });

  it('gives up on a model that never answers', async () => {
    const { user, token } = await app.newUser();
    const silent = new MockLanguageModelV4({
      doStream: ({ abortSignal }: any) => new Promise((_, reject) => abortSignal.addEventListener('abort', () => reject(abortSignal.reason))),
    });
    const events: GenieEvent[] = [];
    await runTurn({ db: app.db, user, token, mcpUrl: `${app.base}/mcp`, message: 'dosa', model: () => silent, emit: (e) => events.push(e), timeoutMs: 500 });
    expect(events).toContainEqual({ type: 'error', message: expect.stringMatching(/too long/) });
  });

  it('enforces an allergy stated in chat even if the model omits it', async () => {
    const [bad] = await app.db.query<any>(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
      WHERE r.city='Bengaluru' AND r.is_open AND 'peanut' = ANY(d.allergens) LIMIT 1`);
    const s = await session([{ tool: 'add_to_cart', args: { dish_id: bad.id } }, { text: 'That has peanuts, sorry.' }]);
    const r = await s.send('snack please, no peanuts');
    const result = r.events.find((e) => e.type === 'tool_result');
    expect(result).toMatchObject({ ok: false, result: { error: { code: 'ALLERGEN_BLOCKED' } } });
    expect((await loadState(app.db, s.user.id)).restrictions.allergens).toEqual(['peanut']);
  });
});
