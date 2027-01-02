---
name: testing
description: "Choose, write, run or debug FarmConnect tests: unit, database, API, browser, payment test mode or offline behaviour. Use when a test fails, is flaky, or a change needs proof."
---

# Testing

`npm test` runs Vitest, `npm run test:browser` runs Playwright after `npm run build`, and `node --test scripts/check-skills.test.mjs` covers the skills. `docs/mock.md` has the setting they need.

`tests/helpers.ts` opens a market with its own database. Nothing waits in it by itself: `market.work()` does the waiting work, and `market.skip(hours)` moves the clock. After each test, `mustAddUp` works out from the tables alone that money and stock add up. It must never use the application's own check, or a broken check would agree with itself.

`tests/database.test.ts` asks the database directly, as each person and both roles. `tests/trouble.test.ts` and `tests/differences.test.ts` have what went wrong in the two audits.

| Level | Is for |
| --- | --- |
| Unit | Prices, VAT, commission, splits, permitted state changes, dates |
| Database | Isolation, constraints, races, migrations. On a real PostgreSQL, never a stand-in |
| API | Roles, refusals, repeated requests, provider messages |
| Browser | The few journeys people pay for: list, buy, collect, refund |

Behaviour changes and their tests go in the same commit.

- Watch a new test fail first. When fixing a fault, reproduce it before touching the code.
- Test the refusal as well as the success.
- Know the answer first: work out the cents by hand, and do not copy them from the output.
- Wait for a condition, never for a fixed time. Give the code its clock, so that a deadline can be tested without waiting.
- Create your own data with unique names. Use invented people, never real ones or copies of production.
- After writing the tests, break the rule in the code and see one fail. We caught all forty of our own, and then an auditor chose fifty others and 44 survived. A third list, of 34, still found 26 gaps. So let somebody else choose them too.
- A test that nobody sees a table needs something in that table.
- Coverage shows what was never run. It does not show that anything is right.

## Cases that always need a test

- Two buyers race for the last item, really at the same time: one wins and the other is not charged
- The same checkout, payment message, refund and payout arrive twice
- A payment message comes late, out of order, with a bad signature, or for the wrong amount
- The system stops after saving a payment message and before finishing it, and the message comes again
- Nobody acts on an order in any state, and the clock moves on: every one reaches an end
- A buyer pays and cancels before the seller accepts: no address was shown
- The provider does not answer, and its success arrives after the order has expired
- A split of an amount that does not divide evenly still adds up to the whole
- One buyer, seller and organisation asks for another's record
- Somebody approves their own order, or one above their limit
- The phone loses its connection after pressing Pay, and the person presses again

Use the provider's test mode and its published test cards. Record its real messages, with personal details removed, and replay those.

## When a test fails

Decide which of the two is wrong, the code or the expectation, and say so. Do not skip, loosen or retry a test to get a green build. A failure that goes away by itself was still seen by somebody.

What could not be run is **not verified**, and the report says so.
