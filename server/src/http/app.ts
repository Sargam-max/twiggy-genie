import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { LanguageModel } from 'ai';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { config } from '../config.ts';
import type { Db } from '../db.ts';
import { loadState, resetChat, runTurn } from '../agent/genie.ts';
import { suggestions } from '../agent/context.ts';
import { geminiModel } from '../agent/model.ts';
import { addToCart, clearCart, placeOrder, previewOrder, viewCart } from '../commerce/cart.ts';
import { getMenu, searchRestaurants } from '../commerce/catalog.ts';
import { DomainError } from '../commerce/errors.ts';
import { createGroupLink, groupAdd, groupView } from '../commerce/group.ts';
import { cancelOrder, listOrders, orderEvents } from '../commerce/orders.ts';
import { ALLERGENS, DIETS, type User } from '../commerce/types.ts';
import * as users from '../commerce/users.ts';
import { buildMcpServer } from '../mcp/server.ts';

type Authed = Request & { user: User; token: string };
const COOKIE = 'tw_session';

function rateLimit(max: number, windowMs = 60_000) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip ?? '';
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) return void res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute.' } });
    if (hits.size > 10_000) hits.clear();
    next();
  };
}

const list = z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(z.enum(ALLERGENS))).optional();
const searchQuery = z.object({
  query: z.string().optional(), cuisine: z.string().optional(), veg: z.stringbool().optional(),
  max_price: z.coerce.number().optional(), min_rating: z.coerce.number().optional(), max_eta_minutes: z.coerce.number().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(), max_spice: z.coerce.number().int().min(0).max(5).optional(),
  diet: z.enum(DIETS).optional(), allergens: list, include_closed: z.stringbool().optional(), limit: z.coerce.number().int().max(50).optional(),
});

export function createApp(db: Db, opts: { model?: () => LanguageModel; selfUrl?: () => string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }), cookieParser());

  const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const auth = async (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req) ?? req.cookies[COOKIE];
    const user = await users.userForToken(db, token);
    if (!user) return void res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Please log in.' } });
    Object.assign(req, { user, token });
    next();
  };
  const h = (fn: (req: Authed, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    const out = await fn(req as Authed, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  };
  const sse = (res: Response) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    return (data: unknown) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`); };
  };

  app.get('/health', (_req, res) => void res.json({ ok: true }));

  // ---- MCP (Streamable HTTP, stateless, bearer token per user) ----
  app.post('/mcp', async (req, res) => {
    const user = await users.userForToken(db, bearer(req));
    if (!user) {
      return void res.status(401).set('WWW-Authenticate', 'Bearer realm="twiggy"')
        .json({ jsonrpc: '2.0', error: { code: -32001, message: 'Missing or invalid bearer token.' }, id: null });
    }
    const server = buildMcpServer(db, user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => void res.status(405).set('Allow', 'POST').end());

  // ---- Auth and profile ----
  const startSession = async (res: Response, user: User) => {
    const token = await users.issueToken(db, user.id);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: 30 * 864e5 });
    return { user };
  };
  app.post('/api/auth/signup', rateLimit(10), h(async (req, res) => startSession(res, await users.signup(db, users.signupSchema.parse(req.body)))));
  app.post('/api/auth/login', rateLimit(10), h(async (req, res) => {
    const { email, password } = z.object({ email: z.string(), password: z.string().max(200) }).parse(req.body);
    return startSession(res, await users.login(db, email, password));
  }));
  app.post('/api/auth/logout', h(async (req, res) => {
    const token = req.cookies[COOKIE];
    if (token) await users.revokeToken(db, token);
    res.clearCookie(COOKIE);
  }));
  app.get('/api/cities', h(() => users.listCities(db)));
  app.get('/api/me', auth, h(async (req) => ({ user: req.user })));
  app.put('/api/me', auth, h(async (req) => ({ user: await users.updateProfile(db, req.user, req.body) })));
  app.post('/api/tokens', auth, h(async (req) => ({ token: await users.issueToken(db, req.user.id, 90) })));
  app.post('/api/eval/token', rateLimit(300), h(async (req, res) => {
    if (!config.evalTokenEnabled) return void res.status(404).json({ error: { code: 'DISABLED', message: 'Disabled.' } });
    const user = await users.createEvalUser(db, req.body);
    return { token: await users.issueToken(db, user.id, 7) };
  }));

  // ---- Commerce API ----
  app.get('/api/restaurants', auth, h(async (req) => {
    const { allergens, ...q } = searchQuery.parse(req.query);
    return { results: await searchRestaurants(db, req.user, { ...q, allergens }) };
  }));
  app.get('/api/restaurants/:id/menu', auth, h(async (req) => getMenu(db, req.user, String(req.params.id), { include_blocked: true })));
  app.get('/api/cart', auth, h((req) => viewCart(db, req.user)));
  app.post('/api/cart/items', auth, h((req) => addToCart(db, req.user, z.object({
    dish_id: z.string(), quantity: z.number().int().optional(), mode: z.enum(['add', 'set']).optional(), replace_cart: z.boolean().optional(),
  }).parse(req.body))));
  app.delete('/api/cart', auth, h((req) => clearCart(db, req.user.id)));
  app.post('/api/orders/preview', auth, h((req) => previewOrder(db, req.user)));
  app.post('/api/orders', auth, h((req) => {
    const b = z.object({ confirmation_id: z.string(), confirm_high_value_total: z.number().int().optional() }).parse(req.body);
    return placeOrder(db, req.user, b.confirmation_id, b.confirm_high_value_total);
  }));
  app.get('/api/orders', auth, h(async (req) => ({ orders: await listOrders(db, req.user) })));
  app.post('/api/orders/:id/cancel', auth, h((req) => cancelOrder(db, req.user, String(req.params.id))));
  app.get('/api/orders/stream', auth, (req, res) => {
    const send = sse(res);
    const onStatus = (e: { user_id: string; order: unknown }) => { if (e.user_id === (req as Authed).user.id) send(e.order); };
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    orderEvents.on('status', onStatus);
    res.on('close', () => { clearInterval(ping); orderEvents.off('status', onStatus); });
  });

  // ---- Genie ----
  const busy = new Set<string>();
  app.get('/api/chat', auth, h(async (req) => ({ transcript: (await loadState(db, req.user.id)).transcript })));
  app.delete('/api/chat', auth, h((req) => resetChat(db, req.user.id)));
  app.post('/api/chat', auth, rateLimit(30), h(async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(1000) }).parse(req.body);
    const { user, token } = req;
    if (busy.has(user.id)) throw new DomainError('BUSY', 'Still working on your last message.', 409);
    busy.add(user.id);
    const send = sse(res);
    // Stop the model call if the browser goes away, so a reload does not leave the chat locked.
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableEnded) gone.abort(); });
    try {
      await runTurn({
        db, user, token, message, emit: send, signal: gone.signal, model: opts.model ?? geminiModel,
        mcpUrl: `${opts.selfUrl?.() ?? `http://127.0.0.1:${config.port}`}/mcp`,
      });
    } catch (e) {
      console.error(e);
      send({ type: 'error', message: 'Something went wrong. Please try again.' });
    } finally {
      busy.delete(user.id);
      send({ type: 'done' });
      res.end();
    }
  }));
  app.get('/api/suggestions', auth, h((req) => suggestions(req.user.lat, req.user.lng)));

  // ---- Group orders (the link itself is the capability; friends need no account) ----
  app.post('/api/group', auth, h(async (req) => ({ token: await createGroupLink(db, req.user, req.body?.restaurant_id) })));
  app.post('/api/group/:token/view', rateLimit(120), h((req) => groupView(db, String(req.params.token), req.body)));
  app.post('/api/group/:token/items', rateLimit(60), h((req) => groupAdd(db, String(req.params.token), req.body)));

  app.use('/api', (_req, res) => void res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } }));
  const web = fileURLToPath(new URL('../../../web/out', import.meta.url));
  if (existsSync(web)) {
    // The export has both group.html and a group/ folder, so the static handler alone would redirect wrongly.
    app.get('/group', (_req, res) => res.sendFile(`${web}/group.html`));
    app.use(express.static(web));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err instanceof DomainError) return void res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err instanceof ZodError) {
      return void res.status(400).json({ error: { code: 'BAD_INPUT', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } });
    }
    if (err?.status && err.status < 500) return void res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: 'Bad request.' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } });
  });
  return app;
}
