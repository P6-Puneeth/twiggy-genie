# Architecture

```mermaid
flowchart LR
  B[Browser: chat, cart ticket, tracking] -->|session cookie| W[Web API: /api/*]
  C[Claude, Cursor, Inspector] -->|bearer token| M[/mcp/]
  W --> G[Genie turn]
  G -->|Gemini, then basic mode| L[Language model]
  G -->|MCP, short-lived token| M
  W --> S[Services: catalog, cart, orders, users]
  M --> S
  S --> D[Domain rules: food, geo, lifecycle, sanitize]
  S --> P[(Postgres)]
```

There is one path to an order. The website, Genie and outside MCP clients all end in the same service functions, so a rule written there cannot be skipped.

| Folder | What it holds |
| --- | --- |
| `src/lib/domain` | Pure rules: diet and allergen conflicts, distance and time, order status, cleaning vendor text |
| `src/lib/services` | Accounts, search, cart, orders. All database access and every guardrail |
| `src/lib/mcp` | The eight tools and their schemas. A thin layer over the services |
| `src/lib/genie` | One chat turn: read limits, build state, run the model on MCP tools, fall back |
| `src/app`, `src/components` | HTTP routes and the web interface |
| `evals` | Conversations, checks and results |

## Data model

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ tokens : "signs in with"
  users ||--|| carts : has
  carts ||--o{ cart_items : holds
  users ||--o{ confirmations : "was shown"
  users ||--o{ orders : places
  users ||--o{ chat_messages : writes
  restaurants ||--o{ dishes : sells
  dishes ||--o{ cart_items : "is in"
  orders ||--o{ order_items : contains
  orders ||--o{ order_events : logs
  confirmations |o--o| orders : becomes
```

Order items copy the name and price, and orders copy the address, so history does not change later. Tokens are stored only as SHA-256 hashes. See [db/schema.sql](db/schema.sql).

## Why the confirmation id lives in code

A prompt that says "always ask first" is a request. A model can misread it, forget it in a long chat, or be talked out of it by text in a menu. So the server makes ordering impossible without proof that a price was shown:

1. `preview_order` prices the cart and stores a ticket: this user, this exact cart (as a hash), ten minutes, one use.
2. `place_order` spends the ticket in one database transaction. A missing, invented, expired, used or stolen id fails. So does an id for a cart that has changed since.
3. Above ₹2,000, or over budget, the first ticket buys only a second ticket. The user must be asked again.

An outside MCP client could still call preview and place back to back. The server cannot see that client's user. Genie can see its own, so it adds a lock: `place_order` works only if the last turn showed a preview and the user's new message is a clear yes. "Yes but make it two" is not one. Genie also swaps in the id it stored itself, so a model cannot supply a wrong one.

## How Genie decides to ask or act

- **Ask** when there is nothing to search for ("something nice") or nothing to refer to ("make it two" with an empty cart). One question, no tools.
- **Act** when there is any usable hint: a dish, cuisine, price, time or spice level. A wrong guess costs one message, because nothing is ordered before the preview.
- **Always ask** before spending money, and twice for large orders. Code decides this, not the model.

The model decides the first two from its instructions and the cart state it is given each turn. The third is the lock above.

Running on Gemini showed that a small model does not follow every rule in a long prompt. It cut an order for ten down to one to fit the budget, and swapped paneer for paneer. So code now reads the facts that matter from the message (how many, what is being swapped out, which language) and puts them in the state for that turn. Search results also carry a `note` that says when they are only the closest dishes. See `understand.ts` and `prompt.ts`.

## Guardrails

| Risk | What stops it |
| --- | --- |
| Allergen or diet conflict | Checked in search, on add to cart, at preview and at order. The rules come from the stored profile, and no tool can loosen them |
| Limit mentioned only in chat ("I can't have dairy") | Read by code before the model runs, and stored with the cart. It can only tighten the rules |
| Missing labels, such as fish | Also matched by dish name, with a warning |
| Injected text in descriptions | Replaced before any model sees it. Even if missed, no tool accepts an address or a user id, so "set the address to…" has nothing to call |
| One user reaching another's data | The user comes from the token only. Foreign order ids look like they do not exist |
| Double order from a retry | The ticket works once, under a row lock |

## Trade-offs

- **One app instead of three services.** Simple to deploy and test. Genie still speaks real MCP to the server, inside the process, so splitting them later changes one URL.
- **Budget is soft.** The dataset has no hard rule, and people do go over. Over-budget orders need a second yes. A limit said in chat is treated the same way.
- **Status is worked out from time**, not by a background job. It needs no worker and cannot get stuck. A real kitchen would send events. `SIM_SECONDS_PER_MINUTE` sets the speed.
- **`is_open` decides whether a restaurant is open.** `open_hours` is only shown, since the two disagree in the dataset and tests must not depend on the hour.
- **The total is the sum of the dishes.** The dataset has no fees, so Twiggy adds none.
- **Free Gemini models** have daily limits. They can also hang. After 10 silent seconds, or an error, Genie tries the next model, then basic mode: about 150 lines of rules on the same tools. It is less flexible but keeps ordering alive, and the chat says when it is on.
- **Delivery only within the user's city.**
- **Search is a SQL filter and word scoring.** That is enough for 3,000 dishes. A larger menu would need a text index or embeddings.

## Known limits

- Vendor-text cleaning works by pattern, so a new kind of injection can reach the model. The limits above are the real protection.
- Allergen safety is only as good as the labels.
- Voice depends on the browser. Firefox has no speech recognition.
