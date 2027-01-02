# FarmConnect: repository guide

FarmConnect SA is a planned online marketplace where South African farmers and
home producers sell food to households, businesses and institutions.

> **Status: a private mock of one journey.** `docs/mock.md` says how to start it,
> what is real in it and what is pretend. `README.md` describes the vision. Its ✅ marks mean "wanted in the first release", not "built".

Where `README.md` and the rules below disagree, the rules win, and the README
is what needs correcting.

## Rules that must not break

Breaking one of these is a fault, not a matter of style.

1. **The server decides identity, role and price.** None of them is ever taken
   from a request. Everybody registers as a customer; any other role is granted
   after a check.
2. **Money is whole cents, in an append-only ledger that balances.** A mistake is
   corrected with a new entry, never by editing an old one.
3. **An online payment counts only when the provider confirms it.** Check the
   signature, then the amount, currency and status with the provider.
4. **Anything that moves money or stock can be repeated safely.** The same request
   or message twice has the effect of once.
5. **Every order ends.** Each unfinished state has a last deadline, and something
   that ends it even if nobody acts.
6. **One customer or organisation never reaches another's data.** The database
   enforces it, not only the application.
7. **A home address is private.** Show a suburb and a rounded distance, and
   nothing that narrows it down. Only a buyer who has paid, and whom the seller
   has accepted, sees the address, close to the time of collection.
8. **Card numbers never reach our servers.** Use the provider's page or token.
9. **FarmConnect holds no customer money.** Wallets, escrow and credit wait for
   legal advice.
10. **No claim without evidence.** Nothing is marked done until it is built and
    tested, and no figure is published without its source.

## Skills

`.claude/skills/` holds one skill for each kind of work. Use the one that fits
before starting, and update it in the same commit when a change makes it wrong.

| Skill | Use it for |
| --- | --- |
| `release-audit` | An independent audit of the design or the product |
| `security-review` | Any change to sign-in, roles, payments, uploads or personal data |
| `security-operations` | Security events, fraud, incidents, leaks, supply chain |
| `dependency-upgrade` | Adding, updating or auditing packages |
| `improvement-loop` | Finding, fixing and proving one problem at a time |
| `maintain-skills` | Adding or correcting a skill |
| `plan-work` | Stories, acceptance criteria, scope and roadmap |
| `choose-tools` | Choosing a tool or provider, and recording the decision |
| `api-change` | Endpoints, permissions and business rules |
| `database-migration` | Tables, constraints, isolation and migrations |
| `testing` | Choosing, writing and debugging tests |
| `web-ui` | Screens, forms, slow networks, languages, accessibility |
| `release-and-operate` | Builds, deployments, backups, recovery |
| `performance-engineering` | Speed, page weight, load and capacity |
| `money-and-payments` | Charges, commission, VAT, refunds, payouts |
| `order-lifecycle` | Order states, stock, delivery, cancellation |
| `sa-compliance` | South African law on food, tax, payments and privacy |
| `marketplace-trust` | Seller checks, listings, reviews, disputes, safety |

## Commands

| Command | Does |
| --- | --- |
| `npm run demo` | Starts the mock on this computer |
| `npm run typecheck` | Checks the types |
| `npm test` | Rules, journeys and safety, on a real PostgreSQL |
| `npm run backup` | Saves the mock's database, and proves that it can be restored |
| `npm run restore -- FILE` | Puts a backup back, when the mock is stopped |
| `npm run build` | Builds the mock into a folder that is not committed |
| `npm run test:browser` | The journeys in Chrome, after a build |
| `node scripts/check-skills.mjs` | Checks every skill and this file |
| `node --test scripts/check-skills.test.mjs` | Tests the checker itself |

The mock needs Node 24, and its tests `TEST_DATABASE_ADMIN_URL`; see `docs/mock.md`.
The last two need only Node 22 or later. Everything runs in CI.

## Decided for the mock

The owner decided these on 1 January 2027, **for a private mock with invented
data**. They are not decisions for real use.

- **Nothing is published.** The mock runs on a person's own computer or behind a
  sign-in, and every page says that it is a demo. It refuses to start in
  production.
- **Only what lies outside FarmConnect is pretend:** payments, SMS, maps and ID
  checks. Orders, stock, permissions and the ledger are built properly.
- **First buyers:** consumers in one invented city, two farmers, one pickup point.
- **Stack:** TypeScript, Node 24, NestJS as one application, PostgreSQL, React.
- **No cash.** One pretend online payment.
- **Buyer does not collect:** the seller is paid, after a reminder and 24 hours.
- **Dispute nobody settles in 7 days:** the buyer is refunded, unless the
  collection code proves the handover.
- **Both sides of a dispute are heard.** The farmer may answer, and may still
  enter the code, which proves the handover.
- **Cancelling is free until the farmer accepts,** 3 orders in 30 days. Cancelling
  first and then paying counts too. A late farmer does not.
- **Two unpaid orders at a time** for each buyer.
- **The bank takes a payment back before the handover:** staff may cancel, and
  the farmer is told to wait.
- **It behaves like a system in real use**, although it is not one: it recovers
  from a crash, compares its money every day, and shows staff what does not
  agree. `docs/mock.md` says what it does not do.

The hours, days and numbers are settings, and first guesses.

## Before real use

Each needs the owner's answer, and the legal ones an attorney's first.

- The real city and the first sellers, and whether they need cash.
- The no-show, cancelling and dispute rules under consumer law, and who decides
  disputes.
- Hosting, and a payment provider that is registered in South Africa and can
  split a payment between sellers.

Known faults, and what became of them, are listed in
`.claude/skills/release-audit/findings.md`.

The owner decides money, legal terms, what is merged and what is released.

**This repository is public.** Never commit a secret, a real person's details or
an unfixed weakness in a running system.
