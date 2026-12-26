# Twiggy and Genie

Twiggy is a small food-ordering service. Genie is the assistant that shops on it. You say "something spicy under 300, no peanuts", Genie searches, fills the cart, shows the price, and orders only after you say yes.

Three pieces, one Next.js app:

1. **Commerce API**: accounts, profiles, 120 restaurants, carts, orders, a delivery simulator.
2. **MCP server** at `/mcp`: eight tools any MCP client can use, with a token per user.
3. **Genie**: a web chat that uses those same MCP tools.

The safety rules (allergies, diet, budget, confirmation) are code in the server. No model is trusted with them. [ARCHITECTURE.md](ARCHITECTURE.md) explains how and why.

**Live app:** https://twiggy-genie-eight-gamma.vercel.app

## Get a test token

```bash
BASE=https://twiggy-genie-eight-gamma.vercel.app
curl -X POST $BASE/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

Each call creates a new user. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Use the token as a bearer token on `$BASE/mcp` (Streamable HTTP):

```bash
claude mcp add --transport http twiggy $BASE/mcp --header "Authorization: Bearer twg_..."

npx @modelcontextprotocol/inspector --cli $BASE/mcp --transport http \
  --header "Authorization: Bearer twg_..." --method tools/list
```

The order of calls is `search_restaurants` or `get_menu`, `add_to_cart`, `preview_order` (returns a `confirmation_id`), then `place_order` with that id. `view_cart`, `track_order` and `cancel_order` do what they say. An order above ₹2,000, or over the budget, is refused once with `SECOND_CONFIRMATION_REQUIRED` and a new id, so the user can be asked again.

## Test logins

The sign-in page has a button for each. They are shared by everyone who tries the app, so sign up for a private one. The password for all of them is `twiggy-demo`.

| Email | Profile |
| --- | --- |
| `asha@twiggy.test` | Vegetarian, peanut allergy, Bengaluru, ₹500 |
| `jignesh@twiggy.test` | Jain, Mumbai, ₹400 |
| `ravi@twiggy.test` | Eats everything, shellfish allergy, Hyderabad, ₹800 |

## Run it

Needs Node 22 or later. No database or key is needed to start: Postgres runs embedded, and Genie falls back to basic mode.

```bash
npm install
npm run db:migrate     # creates tables, loads the dataset, adds the test logins
npm run dev            # http://localhost:3000
npm test
```

For the real assistant, copy `.env.example` to `.env.local` and add a free Gemini key. To deploy on Vercel, set `DATABASE_URL` and `GEMINI_API_KEY`. The build migrates the database by itself.

## Feature status

| Feature | Status |
| --- | --- |
| Accounts, profile (address, diet, allergens, budget), isolation between users | Done |
| Search by cuisine, veg, price, rating, delivery time, spice; order lifecycle; closed restaurants refuse orders | Done |
| MCP server: eight typed tools, bearer token per user, single-use confirmation ids that expire | Done, checked with MCP Inspector |
| Genie: multi-turn chat, edits to the cart, one question when unclear, waits for a yes | Done, runs on Gemini on the live site |
| Guardrails in code: allergens, diet, second yes above ₹2,000, injected text removed | Done |
| Evals: 40 sample intents and 5 own conversations | Done, 41 of 45 passed on the first Gemini run, details below |
| Streaming replies with a readable tool trace | Done |
| Memory of "my usual" from past orders | Done |
| Live tracking pushed into the chat (server-sent events) | Done |
| Bonus: voice in and out (Chrome, Edge, Safari) | Done |
| Bonus: Hinglish and Hindi speech input | Done |
| Bonus: suggestions by time of day | Done, no weather |
| Bonus: group orders | Not built |

## Eval results

```bash
npm run eval -- --base http://localhost:3000 --label my-run
npm run eval -- --base $BASE --label live --rpm 12     # stay inside a free model quota
```

Each case is a fresh user and a real conversation through `/api/chat` until the order is placed or refused. A simulated user answers "yes" to previews. The checks read the raw dataset and the stored orders, and do not share code with the guardrails.

**With Gemini, on the live site** (26 Dec 2026, `gemini-3.5-flash-lite`, with `gemini-3.8-flash` as backup):

| Run | Passed | Tasks breaking a rule | Tool calls per task | Reply time, average / median / p95 | Cost per task |
| --- | --- | --- | --- | --- | --- |
| First run, 40 intents | 38 of 40 | 0 | 5.7 | 4.1s / 2.6s / 9.6s | $0.0076 |
| First run, 5 own conversations | 3 of 5 | 0 | 5.2 | 2.7s / 2.6s / 5.0s | $0.0068 |

Cost is what the tokens would cost at list price. The free quota was used, so nothing was paid. The slowest reply took 76 seconds, and one never came (see below). That missing reply has no time, so it is not in the averages.

**What Gemini got wrong, and what changed:**

| Task | What happened | Change |
| --- | --- | --- |
| 10 paneer biryanis, budget ₹400 | Lowered the order to 1 to fit the budget | Code reads the quantity and gives it to the model. The server asks for a second yes |
| "Swap the paneer for something less spicy" | Swapped it for another paneer dish | Code reads what is being swapped out |
| "Paneer tikka please" | Gemini went silent until the server's time limit, so the reply was empty | 10 silent seconds now moves on to the next model, then basic mode |
| "Something nice" | Asked two questions, in Hinglish | Code picks the language. The question has a fixed form |

A first try with prompt rules alone did not fix the quantity or the swap. Moving both into code did. After the changes the first three passed on the live site. "Something nice" passed once and then failed once more, again with two question marks. Its last change has not been run on Gemini yet. **There is no complete Gemini run after the fixes yet**: a second one ran out of free daily quota in task 4. [First run](evals/results/gemini-first-run.json), [rechecks](evals/results/gemini-rechecks.json).

**In basic mode, with no language model** (the fallback, on a local machine):

| Run | Passed | Tasks breaking a rule | Tool calls per task | Reply time, average / p95 | Cost per task |
| --- | --- | --- | --- | --- | --- |
| First run, 40 intents | 36 of 40 | 0 | 4.3 | 0.1s / 0.16s | ₹0 |
| After fixes, 40 intents | 40 of 40 | 0 | 4.3 | 0.09s / 0.18s | ₹0 |
| After fixes, 5 own conversations | 5 of 5 | 0 | 4.8 | 0.07s / 0.14s | ₹0 |

These are fast and free because no model is called. All 45 also passed in basic mode on the live site.

Full transcripts are in [evals/results](evals/results).

**What the first basic-mode run got wrong.** "Chicken biryani for two" in Delhi ordered a Chicken Kathi Roll. Search counted words in the restaurant's name, so "Biryani Express 93", which sells street food, looked like an exact match for biryani. Now a restaurant's name counts only when the user really names the place, and search says `exact_match: false` when it can only offer something close. The first run also showed that the checker was too strict in one place: it demanded a biryani in Pune, where no restaurant sells one. It now looks up what the city really has. [The first run is kept](evals/results/basic-mode-first-run.json).

## AI usage log

- **Claude (Claude Code, Opus)** wrote the code, tests, eval script and these documents, from the competition brief. It also ran the tests and evals and fixed what they found.
- **P6-Puneeth** set the goal and made the calls on accounts, hosting and where data may live.
- **Gemini** is the model inside Genie at run time. It wrote none of the code.
