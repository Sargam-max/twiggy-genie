/** Smoke test of a running or deployed server: npm run mcp:check -w server -- https://your-app.onrender.com */
import { connectMcp } from '../src/agent/mcp-client.ts';

const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const res = await fetch(`${base}/api/eval/token`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = (await res.json()) as { token: string };
const mcp = await connectMcp(`${base}/mcp`, token);
console.log('tools:', mcp.tools.map((t) => t.name).join(', '));
const step = async (name: string, args: object = {}) => {
  const r = await mcp.call(name, args);
  console.log(r.ok ? 'ok  ' : 'FAIL', name, JSON.stringify(r.data).slice(0, 140));
  if (!r.ok) process.exit(1);
  return r.data;
};
await step('get_menu', { restaurant_id: 'R001' });
await step('add_to_cart', { dish_id: 'D0001' });
const preview = await step('preview_order');
const order = await step('place_order', { confirmation_id: preview.confirmation_id });
await step('track_order', { order_id: order.order_id });
await step('cancel_order', { order_id: order.order_id });
await mcp.close();
