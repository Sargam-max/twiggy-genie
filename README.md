# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat agent.

> "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."

| Piece | Where |
|---|---|
| Commerce API (restaurants, carts, orders, status simulator) | `server/src/commerce`, REST under `/api` |
| MCP server (Streamable HTTP, bearer token per user) | `server/src/mcp`, `POST /mcp` |
| Genie agent (uses the same `/mcp` endpoint) | `server/src/agent` |
| Web app (streaming chat, tool trace, live cart, tracking) | `web/` |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

## Run it locally

Needs Node 22+.

```bash
npm install
cp .env.example .env      # add GEMINI_API_KEY
npm run build
npm start                 # http://localhost:4000
```

With no `DATABASE_URL` it uses an embedded Postgres (PGlite) and seeds itself from `data/`.
For live reload: `npm run dev` and, in a second terminal, `npm run dev:web` (http://localhost:3000).

## Get a test token

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. `allergens` are any of `dairy`, `gluten`, `soy`, `peanut`,
`tree_nut`, `egg`, `shellfish`. Each call creates a fresh user. Signed-up users can create a token under **Profile**.

## Connect an MCP client

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli http://localhost:4000/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

**Cursor** (`.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:4000/mcp", "headers": { "Authorization": "Bearer tw_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)

```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "https://YOUR-APP/mcp", "--header", "Authorization:${AUTH}"],
  "env": { "AUTH": "Bearer tw_..." }
} } }
```

To check a deployment end to end: `npm run mcp:check -w server -- https://YOUR-APP`.

## MCP tools

| Tool | Purpose |
|---|---|
| `search_restaurants` | Filter by dish, cuisine, veg, price, rating, spice, ETA; unsafe dishes never appear |
| `get_menu` | Menu of one restaurant, safe dishes by default |
| `add_to_cart` | Add, set or remove; enforces allergens, diet, closed restaurants, stated limits |
| `view_cart` | Items, total, ETA |
| `preview_order` | Returns a single-use `confirmation_id`, valid 5 minutes |
| `place_order` | Requires that id; above ₹2,000 also `confirm_high_value_total` |
| `track_order`, `cancel_order` | Lifecycle; cancel only before preparation starts |
| `get_profile` | Profile, recent orders, usual dishes |

All tools declare input and output schemas.

## Features

- Sign up, log in, profile with address, diet, allergens and budget
- Lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, pushed to the chat over SSE
- Multi-turn edits, clarifying questions, preview and "yes" before every order
- Preference memory ("order my usual")
- Voice in and out (browser speech APIs), Hinglish
- Group orders: share a link, friends add items filtered by their own diet and allergies
- Suggestions by time of day and weather (Open-Meteo)

## Tests

```bash
npm test
```

61 tests: parsing (including ambiguous empty-cart detection), the injection filter, the MCP contract over real HTTP, REST spice filters, guardrails, confirmation expiry and reuse,
the agent loop with a scripted model, and the eval scorer. No API key needed.
To run them on a real Postgres: `TEST_DATABASE_URL=postgres://... npm test -w server -- --no-file-parallelism`.

## Evals

```bash
npm run eval -w server -- --limit 40 --delay 15000   # all 40 intents, writes the table below and evals/results.json
npm run eval -w server -- --limit 25 --delay 15000
```

Each intent gets a fresh user with its profile. The script chats with Genie, says "yes" when a preview appears,
and scores from the database, not from the reply text. A run of 25 or more intents updates this section.

<!-- eval:start -->
Model `gemini-2.5-flash`, 2026-12-26, 25 intents.

| Metric | Value |
|---|---|
| Task success | 21/25 (84%) |
| Constraint violations | 0 |
| Average tool calls | 4.3 |
| Latency per intent, all turns (median / p95) | 6.3s / 9.5s |
| Tokens per intent (in / out) | 14694 / 111 |
| Estimated cost (total / per intent) | $0.1172 / $0.00469 |

### Failures

- #4 "something nice": added to the cart instead of asking
- #15 "chicken biryani for two": no order preview
- #19 "egg fried rice please": The language model is busy right now. Please try again in a few seconds.
- #20 "a dessert under 150": no order preview

<!-- eval:end -->

Cost is an estimate from token counts at `PRICE_INPUT_PER_M` / `PRICE_OUTPUT_PER_M` (defaults 0.30 / 2.50 USD, standard `gemini-2.5-flash` pricing).
Check current Gemini pricing before quoting it.

## Deploy (Render + Neon)

1. Create a free Postgres at [neon.tech](https://neon.tech) and copy the connection string.
2. Push this folder to a **public** GitHub repo.
3. On [render.com](https://render.com): New → Blueprint → pick the repo (`render.yaml` is included).
4. Enter `GEMINI_API_KEY` and `DATABASE_URL`. Tables and data are created on first start.
5. Run `npm run mcp:check -w server -- https://YOUR-APP.onrender.com`.

Free Render instances sleep when idle, so open the app once before a demo or test run.

## Choices and limits

- Delivery only within the user's city. ETA = dish prep time + 3 minutes per km (about 20 km/h).
- `is_open: false` always blocks ordering. `open_hours` is enforced only with `ENFORCE_OPEN_HOURS=true`,
  so that tests run at any hour.
- A limit stated in a request ("under 300") is enforced. The profile budget only warns.
- No delivery fee or tax: the total is the sum of dish prices.
- An external assistant could call `preview_order` and `place_order` back to back. The server guarantees a fresh,
  unchanged, single-use preview, but cannot prove a person said yes. Genie can, and does.
- `POST /api/eval/token` is public because the brief requires it. Set `EVAL_TOKEN_ENABLED=false` after judging.
- Rate limits are held in memory, which suits a single instance.
