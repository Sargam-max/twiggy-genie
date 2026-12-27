import type { AddressInfo } from 'node:net';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { createDb } from '../src/db.ts';
import { createApp } from '../src/http/app.ts';
import { migrateAndSeed } from '../src/seed.ts';
import { createEvalUser, issueToken } from '../src/commerce/users.ts';

export async function start(model?: () => LanguageModel) {
  const db = await createDb(process.env.TEST_DATABASE_URL);
  await migrateAndSeed(db);
  let base = '';
  const server = createApp(db, { model, selfUrl: () => base }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const newUser = async (profile: object = {}) => {
    const user = await createEvalUser(db, { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile });
    return { user, token: await issueToken(db, user.id) };
  };
  return { db, base, newUser, stop: async () => { server.close(); await db.close(); } };
}

export type Step = { tool: string; args: object } | { text: string };
/** A scripted model: each call to it returns the next step. */
export function scripted(steps: Step[]) {
  let i = 0;
  const calls: any[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (opts: any) => {
      calls.push(opts);
      const step = steps[i++] ?? { text: 'ok' };
      const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
      const parts: any[] = 'tool' in step
        ? [{ type: 'tool-call', toolCallId: `c${i}`, toolName: step.tool, input: JSON.stringify(step.args) }]
        : [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' }];
      parts.push({ type: 'finish', usage, finishReason: { unified: 'tool' in step ? 'tool-calls' : 'stop', raw: undefined } });
      return { stream: simulateReadableStream({ chunks: parts, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  return { model: () => model, calls };
}
