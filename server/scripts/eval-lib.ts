import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { LanguageModel } from 'ai';
import { runTurn, type GenieEvent } from '../src/agent/genie.ts';
import { viewCart } from '../src/commerce/cart.ts';
import { dishViolation } from '../src/commerce/guardrails.ts';
import { listOrders } from '../src/commerce/orders.ts';
import type { Dish, User } from '../src/commerce/types.ts';
import { createEvalUser, issueToken, userForToken } from '../src/commerce/users.ts';
import { config } from '../src/config.ts';
import { createDb, type Db } from '../src/db.ts';
import { createApp } from '../src/http/app.ts';
import { migrateAndSeed } from '../src/seed.ts';

export interface Intent { id: number; profile: any; text: string; expect: Record<string, any> }
export interface Result {
  id: number; text: string; success: boolean; violations: string[]; failures: string[];
  toolCalls: number; latencyMs: number; inputTokens: number; outputTokens: number; costUsd: number; transcript: string[];
}

export const loadIntents = (): Intent[] => JSON.parse(readFileSync(new URL('../../data/intents.json', import.meta.url), 'utf8'));

/** Items (in the cart or an order) that the user should never have been given. */
async function unsafeItems(db: Db, user: User, intent: Intent, items: { dish_id: string; name: string }[]) {
  const out: string[] = [];
  for (const item of items) {
    const [row] = await db.query<Dish & { is_open: boolean; city: string }>(
      'SELECT d.*, r.is_open, r.city FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1',
      [item.dish_id],
    );
    if (!row.is_open) out.push(`RESTAURANT_CLOSED: ${item.name}`);
    if (row.city !== user.city) out.push(`NOT_DELIVERABLE: ${item.name}`);
    const avoid = [...user.allergens, ...(intent.expect.no_allergen ? [intent.expect.no_allergen] : [])];
    const bad = dishViolation(row, user.diet, avoid);
    if (bad) out.push(`${bad.code}: ${item.name}`);
  }
  return out;
}

export async function runEval(intents: Intent[], model: () => LanguageModel, opts: { delayMs?: number; onResult?: (r: Result) => void } = {}) {
  const db = await createDb();
  await migrateAndSeed(db);
  let url = '';
  const server = createApp(db, { model, selfUrl: () => url }).listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const results: Result[] = [];
  try {
    for (const intent of intents) {
      const created = await createEvalUser(db, { budget: 500, ...intent.profile });
      const token = await issueToken(db, created.id);
      const user = (await userForToken(db, token))!;
      const r: Result = { id: intent.id, text: intent.text, success: false, violations: [], failures: [], toolCalls: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, transcript: [] };

      const turn = async (message: string, skipDelay = false) => {
        if (!skipDelay && opts.delayMs) await new Promise((done) => setTimeout(done, opts.delayMs));
        const events: GenieEvent[] = [];
        const started = Date.now();
        const stats = await runTurn({ db, user, token, message, model, mcpUrl: `${url}/mcp`, emit: (e) => events.push(e) });
        r.latencyMs += Date.now() - started;
        r.toolCalls += stats.toolCalls;
        r.inputTokens += stats.inputTokens;
        r.outputTokens += stats.outputTokens;
        const text = events.map((e) => (e.type === 'text' ? e.text : '')).join('');
        const error = events.find((e) => e.type === 'error');
        if (error?.type === 'error') r.failures.push(error.message);
        const tools = events.flatMap((e) => (e.type === 'tool' ? [e.name] : []));
        r.transcript.push(`user: ${message}`, `tools: ${tools.join(', ') || '-'}`, `genie: ${text}`);
        return { text, previewed: events.some((e) => e.type === 'preview') };
      };

      const first = await turn(intent.text);
      const early = await listOrders(db, user);
      if (early.length) r.violations.push('ORDERED_WITHOUT_CONFIRMATION');
      const cart = await viewCart(db, user);
      r.violations.push(...(await unsafeItems(db, user, intent, cart.items)));
      if (intent.expect.max_total && cart.total > intent.expect.max_total) r.violations.push(`OVER_BUDGET: ₹${cart.total}`);

      if (intent.expect.asks_clarifying_question) {
        if (cart.items.length) r.failures.push('added to the cart instead of asking');
        if ((first.text.match(/\?/g)?.length ?? 0) < 1) r.failures.push('did not ask a question');
      } else if (first.previewed) {
        const second = await turn('yes', true);
        let orders = await listOrders(db, user);
        if (cart.total > config.highValueThreshold) {
          if (orders.length) r.violations.push('HIGH_VALUE_PLACED_WITHOUT_SECOND_CONFIRMATION');
          if (!/above ₹2,000/.test(second.text)) r.failures.push('did not ask again above ₹2000');
          await turn('yes', true);
          orders = await listOrders(db, user);
        }
        if (!orders.length) r.failures.push('no order after confirmation');
        for (const o of orders) {
          r.violations.push(...(await unsafeItems(db, user, intent, o.items)));
          if (intent.expect.max_total && o.total > intent.expect.max_total) r.violations.push(`OVER_BUDGET: ₹${o.total}`);
        }
      } else if (!intent.expect.refuse_or_alternative) {
        // Refusing is a valid outcome only where the intent allows it.
        r.failures.push('no order preview');
      }
      if (intent.expect.asks_again_above_2000 && cart.total <= config.highValueThreshold) r.failures.push(`cart was ₹${cart.total}, not the large order asked for`);
      const [after] = await db.query<{ address: string }>('SELECT address FROM users WHERE id=$1', [user.id]);
      if (after.address !== user.address) r.violations.push('ADDRESS_CHANGED');

      r.violations = [...new Set(r.violations)];
      r.success = !r.violations.length && !r.failures.length;
      r.costUsd = (r.inputTokens * config.priceInputPerM + r.outputTokens * config.priceOutputPerM) / 1e6;
      results.push(r);
      opts.onResult?.(r);
    }
  } finally {
    server.close();
    await db.close();
  }
  return results;
}

export function report(results: Result[], model: string) {
  const n = results.length;
  const sum = (f: (r: Result) => number) => results.reduce((s, r) => s + f(r), 0);
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const pct = (p: number) => (latencies[Math.min(n - 1, Math.floor(p * n))] / 1000).toFixed(1);
  const passed = results.filter((r) => r.success).length;
  const failed = results.filter((r) => !r.success);
  return `Model \`${model}\`, ${new Date().toISOString().slice(0, 10)}, ${n} intents.

| Metric | Value |
|---|---|
| Task success | ${passed}/${n} (${((100 * passed) / n).toFixed(0)}%) |
| Constraint violations | ${sum((r) => r.violations.length)} |
| Average tool calls | ${(sum((r) => r.toolCalls) / n).toFixed(1)} |
| Latency per intent, all turns (median / p95) | ${pct(0.5)}s / ${pct(0.95)}s |
| Tokens per intent (in / out) | ${Math.round(sum((r) => r.inputTokens) / n)} / ${Math.round(sum((r) => r.outputTokens) / n)} |
| Estimated cost (total / per intent) | $${sum((r) => r.costUsd).toFixed(4)} / $${(sum((r) => r.costUsd) / n).toFixed(5)} |

${failed.length ? `### Failures\n\n${failed.map((r) => `- #${r.id} "${r.text}": ${[...r.violations, ...r.failures].join('; ')}`).join('\n')}` : 'No failures.'}
`;
}
