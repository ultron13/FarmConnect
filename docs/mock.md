# The mock

A private demo of one journey, with invented people and pretend payments. It is
built to behave like a system in real use, but it is not ready for real use, and
it is published nowhere.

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
address in it, and put your database's address in the two others.

Keep `.env`: the stored database has its passwords. To use another port for the
database, change it in all four places in that file.

It answers only on your own computer, so a phone on the same network cannot open
it. There is no setting to change that.

## Try what goes wrong

| To see | Do |
| --- | --- |
| An order that ends unpaid | Order, stay on the payment page, let 1 hour pass in another window, then try to pay. The page is closed |
| A payment told twice, or never | Choose it on the payment page. "Never" takes about a minute |
| A payment of another amount | Choose it there, and look at To do as staff |
| A bank that takes a payment back | Pay, and choose it on the same page. The farmer is told to wait, and staff decide |
| The last crate | List one, and order it as both customers |
| A farmer who does not answer | Pay, then let 1 day pass |
| A no-show | Get it ready, let 1 day pass twice |
| A dispute | Report a problem. Answer as the farmer, or enter the code. Decide as staff, or let 7 days pass |
| Too many cancelled orders | Cancel three paid orders, and look at the fourth |
| Too many unpaid orders | Order twice without paying, and then a third time |
| A crash | End the `main.js` process, or restart the database. The demo goes on |

## What is real and what is pretend

| Built properly | Pretend | Not built |
| --- | --- | --- |
| Orders, stock and deadlines | The payment company, and its fee of 3% and R1 | Passwords, registration, a second step for staff |
| Who may see and change what, also in the database | SMS: messages appear on a page | Checks on sellers, certificates, tax status |
| The ledger, refunds and payouts. One that fails is tried for ever, and staff see it | Signing in: you choose a person | Checks on listings, beyond a few words such as milk |
| Payment messages: signed, repeated, lost, for another amount, or taking money back | The clock, which you can push forward | Delivery, home pickup, couriers |
| Both sides of a dispute | The pickup point and every person | Partial refunds, appeals, selling by weight |
| A daily comparison with the payment company. What differs is asked about, then waits for staff, with the payouts it concerns | | Recalls, reviews, photos, other languages |
| A trail of what staff did and what was refused | | Different rights for different staff |
| Health checks, one log line for each request, limits on requests | | Alerts that reach somebody, a place that collects the logs |
| Backups that are proved by restoring them | | A schedule for backups, and a copy on another machine |

One computer runs all of it, so when that computer stops, so does the mock. How
many people it can serve at once was not measured. With 200 000 finished orders
the pages measured answered within a quarter of a second, on one test computer. One buyer
can still keep food off sale by ordering again and again without paying. The commission of 10% is a guess.

## How it fits together

One NestJS application serves the pages and the API, with PostgreSQL behind it.

| Where | What |
| --- | --- |
| `shared/api.ts` | What the server answers and the pages read |
| `server/src/states.ts` | The only changes an order can make |
| `server/src/parts.ts` | One change of an order. The database does what belongs to it |
| `server/src/settings.ts` | The rules that the database needs, saved at each start |
| `server/src/payments.ts` | Money in, back and out, and the comparison |
| `server/src/worker.ts` | Deadlines, lost messages, refunds and payouts |
| `server/src/provider.ts` | The interface to a payment provider, and the pretend one |
| `server/migrations/` | The tables, who may see and change what, and all that follows from a change: history, messages, stock, refunds, payouts, ledger |
| `client/src/words.ts` | Every sentence on the screen |

The server signs in to the database as two users. One answers people, and the
other does what nobody does by hand: it believes the payment company, ends what
is late, and sends money. Neither can write the ledger, or a refund or payout.

A real payment provider replaces one class in `server/src/provider.ts`. It also
needs its own signature check, a contract, and the legal answers in `CLAUDE.md`.

## Look after it

`http://localhost:3000/api/health/ready` answers 200 when the database answers
and the jobs are being done, and 503 when not. Staff see the same on System.

`npm run backup` writes to `backups/`, which is never committed, also while the
demo runs. To put one back, stop the demo and run
`npm run restore -- backups/NAME.dump`. It replaces everything, or nothing. A
backup from an older version is brought up to date at the next start. Then
everybody signs in again.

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
