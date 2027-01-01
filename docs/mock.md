# The mock

A private demo of one journey, with invented people and pretend payments. It is
not stable, not for real use, and published nowhere.

A farmer lists tomatoes. A customer orders and pays with a pretend payment. The
farmer accepts, the customer collects with a code, and the ledger balances.

## Start it

You need Node 24 or later, and Docker.

```
npm ci
npm run demo
```

Then open <http://localhost:3000>. To be the buyer and the farmer at once, open
a second browser or a private window. Ctrl+C stops it. `docker compose down`
stops the database, and `docker compose down --volumes` also empties it.

Without Docker, use a PostgreSQL 16 or later that holds nothing else. Run the
command once to get a `.env`, then set `OWN_DATABASE=1` and your administrator
address in it.

It answers only on your own computer, so a phone on the same network cannot open
it. There is no setting to change that.

## Try what goes wrong

| To see | Do |
| --- | --- |
| A late payment | Order, stay on the payment page, let 1 hour pass in another window, then pay |
| A payment told twice, or never | Choose it on the payment page. "Never" takes about a minute |
| A declined payment | Choose it, then pay again from My orders |
| The last crate | List one, and order it as both customers |
| A farmer who does not answer | Pay, then let 1 day pass |
| A no-show | Get it ready, let 1 day pass twice |
| A dispute | Report a problem. Decide as staff, or let 7 days pass |

## What is real and what is pretend

| Built properly | Pretend | Not built |
| --- | --- | --- |
| Orders, stock and deadlines | The payment company, and its fee of 3% and R1 | Passwords and registration |
| Who may see and do what, also in the database | SMS: messages appear on a page | Checks on sellers, certificates, tax status |
| The ledger, refunds and payouts | Signing in: you choose a person | Delivery, home pickup, couriers |
| Signed, repeated and lost payment messages | The clock, which you can push forward | Partial refunds, selling by weight |
| | The pickup point and every person | Reviews, photos, recalls, other languages |

It also has no limits on how often somebody may ask, no backups and no alerts.
The commission of 10% is a setting and a guess, not a decision.

## How it fits together

One NestJS application serves the pages and the API, with PostgreSQL behind it.

| Where | What |
| --- | --- |
| `shared/api.ts` | What the server answers and the pages read |
| `server/src/states.ts` | The only changes an order can make |
| `server/src/parts.ts` | One change with its history, stock, money and notices |
| `server/src/payments.ts` | Money in, back and out |
| `server/src/worker.ts` | Deadlines, lost messages, refunds and payouts |
| `server/src/provider.ts` | The interface to a payment provider, and the pretend one |
| `server/migrations/` | The tables, and who may see which rows |
| `client/src/words.ts` | Every sentence on the screen |

A real payment provider replaces one class in `server/src/provider.ts`. It also
needs its own signature check, a contract, and the legal answers in `CLAUDE.md`.

## Test it

```
export TEST_DATABASE_ADMIN_URL=postgres://postgres:PASSWORD@127.0.0.1:5433/postgres
npm run typecheck
npm test
npm run build
npm run test:browser
```

The password is in `.env`. Tests make databases and roles of their own and
remove them. The browser tests use the Chrome on your computer.
