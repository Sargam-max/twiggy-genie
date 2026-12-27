# Architecture

```
 Claude / Cursor / Inspector ──┐
                               │  MCP (Streamable HTTP, Bearer token)
 Genie agent ──────────────────┤
     ▲  SSE                    ▼
 Next.js web app ── REST ──► Express ──► commerce core ──► Postgres
                                             ▲
                                  order status simulator
```

One Node process serves the API, `/mcp`, the agent and the static web app, so there is one thing to deploy.
The commerce core is the only code that touches carts and orders. REST, MCP and group links all call it,
so no path can skip a rule.

## Data model

`users`, `tokens` (SHA-256 hashes only), `restaurants`, `dishes`, `carts`, `cart_items`, `confirmations`,
`orders`, `chat_sessions`, `group_links`. Every cart and order row carries a user id that comes from the token,
never from a tool argument.

## Guardrails live in code

| Rule | Enforced in |
|---|---|
| Allergens and diet | `dishViolation`, at add, preview and place |
| Closed or undeliverable restaurant | add, preview and place |
| Stated budget and ETA | stored on the cart; add (budget), preview and place (both) |
| Order needs a preview | `place_order` checks the confirmation row |
| Above ₹2,000 | `place_order` requires the exact total as a second argument |
| User says yes first (Genie) | the model is not given `place_order` |
| Injected restaurant text | withheld before any client sees it |

Passwords use scrypt. Web sessions are HttpOnly, SameSite=Lax cookies.

## Why the confirmation id lives in code

A prompt saying "ask before ordering" is a request a model can misread, or that injected text can argue against.
The confirmation id is a database row: issued only by `preview_order`, tied to one user and to a hash of the cart,
prices, address, profile and limits, valid for five minutes, and marked used inside the same transaction that
creates the order. A made-up, stale, reused or borrowed id fails whatever the model believes.

## How Genie decides to ask or to act

1. **Code first.** A message that is only a yes or a no, while a preview is pending, never reaches the model:
   the server places the order or drops it. "Yes, but remove the coke" is not only a yes, so it goes to the model.
2. **Limits are read by code** (`agent/parse.ts`): allergies, diet, budget and time, in English and Hinglish.
   They are injected into tool arguments and saved on the cart, so the model cannot forget them.
3. **The model judges ambiguity.** If it can tell what kind of food is wanted, it picks and shows a preview, which
   the user can edit. If it cannot ("something nice", "make it two" with an empty cart), it asks one question.
   A wrong guess is cheap because nothing is ordered without a yes.
4. **Code closes the loop.** If the model changed the cart and skipped the preview, the server previews anyway.

## Injection defence, in layers

1. A pattern filter hides suspicious descriptions. Patterns can be evaded, so it is not relied on.
2. No tool can change the address.
3. The model cannot place orders.
4. Every dish rule is checked from structured fields, never from text.

## One eval failure and what changed

In the first 25-intent live eval against `gemini-2.5-flash` (21/25 passed, 0 constraint violations), intent **#4** (`"something nice"`, empty cart) failed with `added to the cart instead of asking`. Even after tightening `server/src/agent/prompt.ts` to explicitly forbid calling `search_restaurants`, `get_menu`, or `add_to_cart` on ambiguous requests, the model still called `search_restaurants` 7 times and added `Paneer Butter Masala` (₹184) to the cart.

**What changed:** moved the check into code (`isAmbiguous` in `server/src/agent/parse.ts`, invoked in `server/src/agent/genie.ts` before calling the model when the cart is empty), matching how `isYes` and `isNo` already bypass the model. Requests like `"something nice"`, `"surprise me"`, `"make it two"`, and `"the same"` with an empty cart now return one short clarifying question immediately with 0 tool calls and 0 token cost. Re-running `#4` now passes cleanly.

Also in that same eval run, `prompt.ts` was tightened to reply in English when the user writes in English (previously it occasionally defaulted to Hinglish on English prompts). The other non-passing intents in the 25-intent run were honest dataset/provider outcomes: `#15` (`"chicken biryani for two"` in Delhi, where the dataset has 0 biryani dishes at open restaurants), `#20` (`"a dessert under 150"` in Mumbai, where there are 0 veg tree-nut-free desserts under ₹150), and `#19` (a transient Gemini `503 UNAVAILABLE` mid-stream, which now returns a clear retry message).

## With more time

A shared store for rate limits and order events (several instances), OAuth for MCP clients, MCP elicitation for
a client-side confirmation prompt, and a model-based second check on restaurant text.
