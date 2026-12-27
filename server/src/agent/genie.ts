import { dynamicTool, isStepCount, jsonSchema, streamText, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import type { Db } from '../db.ts';
import { clearCart, setCartRestrictions, viewCart } from '../commerce/cart.ts';
import { usuals } from '../commerce/orders.ts';
import type { Restrictions, User } from '../commerce/types.ts';
import { config } from '../config.ts';
import { suggestions } from './context.ts';
import { connectMcp } from './mcp-client.ts';
import { isAmbiguous, isNo, isYes, parseRestrictions, updateRestrictions } from './parse.ts';
import { systemPrompt } from './prompt.ts';

export type GenieEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; ok: boolean; result: unknown }
  | { type: 'preview'; preview: any }
  | { type: 'order'; order: any }
  | { type: 'cart' }
  | { type: 'error'; message: string };

interface Pending { confirmation_id: string; total: number; high: boolean; asked_high: boolean }
export interface ChatState {
  messages: ModelMessage[];
  transcript: { role: 'user' | 'assistant'; text: string }[];
  restrictions: Restrictions;
  pending: Pending | null;
}
const emptyState = (): ChatState => ({ messages: [], transcript: [], restrictions: {}, pending: null });

export async function loadState(db: Db, userId: string): Promise<ChatState> {
  const [row] = await db.query<{ state: ChatState }>('SELECT state FROM chat_sessions WHERE user_id=$1', [userId]);
  return row?.state ?? emptyState();
}
const saveState = (db: Db, userId: string, s: ChatState) =>
  db.query('INSERT INTO chat_sessions VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET state=$2', [userId, JSON.stringify(s)]);

export async function resetChat(db: Db, userId: string) {
  await db.query('DELETE FROM chat_sessions WHERE user_id=$1', [userId]);
  await clearCart(db, userId);
}

/** Keep recent history, always starting at a user message so tool calls stay paired with results. */
function trim(messages: ModelMessage[], max = 40) {
  if (messages.length <= max) return messages;
  const start = messages.findIndex((m, i) => i >= messages.length - max && m.role === 'user');
  return start < 0 ? [] : messages.slice(start);
}

const CART_TOOLS = new Set(['add_to_cart']);
const RESTRICTED_TOOLS = new Set(['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order']);
/** place_order is deliberately not offered to the model: only an explicit yes from the user triggers it. */
const HIDDEN_TOOLS = new Set(['place_order']);

/** Stated limits override whatever the model passed, unless the model's value is stricter. */
function withLimits(name: string, args: any, r: Restrictions) {
  if (!RESTRICTED_TOOLS.has(name)) return args;
  const out = { ...args };
  if (r.diet) out.diet = r.diet;
  if (r.allergens) out.avoid_allergens = [...new Set([...(args.avoid_allergens ?? []), ...r.allergens])];
  if (r.max_total) out.max_total = Math.min(r.max_total, args.max_total ?? Infinity);
  if (r.max_eta_minutes) out.max_eta_minutes = Math.min(r.max_eta_minutes, args.max_eta_minutes ?? Infinity);
  return out;
}

export interface TurnResult { inputTokens: number; outputTokens: number; toolCalls: number }

export async function runTurn(opts: {
  db: Db; user: User; token: string; mcpUrl: string; message: string; model: () => LanguageModel;
  emit: (e: GenieEvent) => void; signal?: AbortSignal; timeoutMs?: number;
}): Promise<TurnResult> {
  const { db, user, message, emit } = opts;
  // A model call that never answers must not hold the chat open.
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? config.modelTimeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const state = await loadState(db, user.id);
  const stats: TurnResult = { inputTokens: 0, outputTokens: 0, toolCalls: 0 };
  const mcp = await connectMcp(opts.mcpUrl, opts.token);
  let reply = '';
  const say = (text: string) => { reply += text; emit({ type: 'text', text }); };

  const call = async (name: string, args: object, id = `srv-${Math.random().toString(36).slice(2, 10)}`) => {
    stats.toolCalls++;
    emit({ type: 'tool', id, name, args });
    const res = await mcp.call(name, args);
    emit({ type: 'tool_result', id, ok: res.ok, result: res.data });
    if (CART_TOOLS.has(name) && res.ok) emit({ type: 'cart' });
    return res;
  };

  const offerPreview = (p: any) => {
    state.pending = { confirmation_id: p.confirmation_id, total: p.total, high: p.requires_high_value_confirmation, asked_high: false };
    emit({ type: 'preview', preview: p });
  };
  const previewNow = async () => {
    const res = await call('preview_order', withLimits('preview_order', {}, state.restrictions));
    if (res.ok) {
      offerPreview(res.data);
      say(`${reply ? '\n\n' : ''}${res.data.items.map((i: any) => `${i.quantity} × ${i.name}${i.added_by ? ` (${i.added_by})` : ''}`).join(', ')} from ${res.data.restaurant_name}: ₹${res.data.total}, about ${res.data.eta_minutes} min. Reply "yes" to place the order.`);
    } else {
      state.pending = null;
      say(`${reply ? '\n\n' : ''}I can't order this yet: ${res.data.error.message}`);
    }
  };
  /** Records an exchange handled without the model, so later turns know about it. */
  const remember = () => state.messages.push({ role: 'user', content: message }, { role: 'assistant', content: reply });

  try {
    state.restrictions = updateRestrictions(state.restrictions, parseRestrictions(message));
    const pending = state.pending;
    state.pending = null;

    if (pending && isYes(message)) {
      const res = await call('place_order', {
        confirmation_id: pending.confirmation_id,
        ...(pending.asked_high ? { confirm_high_value_total: pending.total } : {}),
      });
      if (res.ok) {
        state.restrictions = {};
        emit({ type: 'order', order: res.data });
        emit({ type: 'cart' });
        say(`Order placed! ₹${res.data.total} from ${res.data.restaurant_name}, arriving in about ${res.data.eta_minutes} minutes. Order id: ${res.data.order_id}.`);
      } else if (res.data.error.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
        state.pending = { ...pending, asked_high: true };
        say(`Just checking again: this order is ₹${pending.total}, above ₹2,000. Reply "yes" once more to place it.`);
      } else {
        const { code, message: why } = res.data.error;
        say(code === 'CART_CHANGED' ? 'Your cart changed since the preview, so please check it again.'
          : code === 'CONFIRMATION_EXPIRED' ? 'That preview expired, so here is a fresh one.' : why);
        await previewNow();
      }
      remember();
    } else if (pending && isNo(message)) {
      say("Okay, I haven't placed it. Your cart is saved; tell me what to change.");
      remember();
    } else if (isAmbiguous(message) && !(await viewCart(db, user)).items.length) {
      say('Sure! What kind of food are you in the mood for — cuisine, spice level, or a budget?');
      remember();
    } else {
      // Make the cart follow what the user last said (e.g. a raised budget).
      await setCartRestrictions(db, user.id, state.restrictions);
      let cartChanged = false;
      let lastPreview: any = null;

      const tools: ToolSet = {};
      for (const t of mcp.tools) {
        if (HIDDEN_TOOLS.has(t.name)) continue;
        tools[t.name] = dynamicTool({
          description: t.description,
          inputSchema: jsonSchema(t.inputSchema as any),
          execute: async (args: any, { toolCallId }) => {
            const res = await call(t.name, withLimits(t.name, args, state.restrictions), toolCallId);
            if (res.ok && CART_TOOLS.has(t.name)) { cartChanged = true; lastPreview = null; }
            if (res.ok && t.name === 'preview_order') lastPreview = res.data;
            return res.data;
          },
        });
      }

      const [cart, usual, hint] = await Promise.all([viewCart(db, user), usuals(db, user), suggestions(user.lat, user.lng)]);
      state.messages.push({ role: 'user', content: message });
      const result = streamText({
        model: opts.model(),
        instructions: systemPrompt(user, state.restrictions, cart, usual.slice(0, 5), `${hint.meal}. ${hint.note}`),
        messages: trim(state.messages),
        tools,
        stopWhen: isStepCount(10),
        temperature: 0.2,
        maxRetries: 2,
        abortSignal: signal,
        onError: () => {},
      });
      for await (const part of result.stream) {
        if (part.type === 'text-delta') say(part.text);
        if (part.type === 'error') throw part.error;
        if (part.type === 'abort') break;
      }
      signal.throwIfAborted();
      state.messages.push(...(await result.responseMessages));
      const usage = await result.usage;
      stats.inputTokens = usage.inputTokens ?? 0;
      stats.outputTokens = usage.outputTokens ?? 0;

      // The preview is guaranteed by code, not left to the model.
      const now = await viewCart(db, user);
      if (lastPreview) {
        offerPreview(lastPreview);
        if (!/\byes\b|\bhaan\b/i.test(reply)) say(`${reply ? '\n\n' : ''}Reply "yes" to place this order (₹${lastPreview.total}).`);
      } else if (cartChanged && now.items.length) {
        await previewNow();
      }
    }
  } catch (e: any) {
    console.error('genie turn failed', e);
    state.pending = null;
    while (state.messages.at(-1)?.role === 'user') state.messages.pop();
    const cause = e?.lastError ?? e;
    const status = cause?.statusCode ?? e?.statusCode;
    const detail = `${e?.message ?? ''} ${cause?.message ?? ''}`;
    emit({ type: 'error', message: deadline.aborted
      ? 'The language model took too long to answer. Please try again.'
      : /api key|API_KEY/i.test(detail)
      ? 'The language model is not configured. Set GEMINI_API_KEY on the server.'
      : status === 429 || /\b429\b|quota|rate[- ]limit|RESOURCE_EXHAUSTED/i.test(detail)
      ? 'The language model is rate-limited right now. Please wait a moment and try again.'
      : status === 503 || /\b503\b|high demand|overloaded|UNAVAILABLE/i.test(detail)
      ? 'The language model is busy right now. Please try again in a few seconds.'
      : 'Genie could not reach the language model. Please try again.' });
  } finally {
    try { await mcp.close(); } catch { /* ignore transport close errors */ }
    state.messages = trim(state.messages);
    state.transcript.push({ role: 'user', text: message });
    if (reply) state.transcript.push({ role: 'assistant', text: reply });
    state.transcript = state.transcript.slice(-60);
    await saveState(db, user.id, state);
  }
  return stats;
}
