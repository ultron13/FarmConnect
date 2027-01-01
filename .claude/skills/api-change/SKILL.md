---
name: api-change
description: "Design, add or change a FarmConnect API endpoint, permission, business rule, validation, pagination, webhook, idempotency key or setting."
---

# Changing the API

The endpoints in `README.md` are a sketch. Several take a role, price, approver or card from the caller; do not build them as written.

Keep three jobs apart, whatever the framework: the **route** checks permission and shape, the **service** holds the rules, the **repository** holds every query. In the mock these are `server/src/routes.ts`, `server/src/orders.ts` and `server/src/store.ts`; smaller queries still sit in the services.

## Steps

1. Write the request and response types first. An unknown field is an error, not ignored.
2. State who may call it and how it is limited to what is theirs. `@Access` on the route says it. One without it is closed to everybody, and a test walks all routes.
3. Take the user and organisation from the session. An organisation in the address is *checked* against membership.
4. Work out prices, fees, points and limits on the server. Show the buyer the total that will be charged, and refuse if it has changed since.
5. Write the change, its audit entry and any message to be sent in one transaction. The entry for a *refusal* is written outside it, or it disappears with what was refused.
6. Return a type made for the answer, never a database row: a new column must not appear in public by itself.
7. Test the success, the refused role, somebody else's record, and the same request twice.

## Rules

- Money is whole cents with a currency, and quantities carry a unit: `priceCents`, `quantityGrams`.
- Times are UTC with an offset. A delivery day is a date in South Africa.
- Anything that charges, orders, refunds, approves or pays out requires an idempotency key. The same key with different content is refused.
- Somebody else's record answers 404, not 403: 403 confirms that it exists.
- A correction names the version that the person saw, and is refused if it has changed.
- Lists have a limit and a cursor, with what is most urgent first: `page` in `server/src/store.ts`. A public list shows only what a stranger may see.
- Something with a history is closed or hidden, never deleted: a product that was sold stays on the old order, at the old price.
- Changing a state is its own action, such as cancel or approve, not an update of a status field. See `order-lifecycle`.
- **Never wait for another company's server inside a database transaction.** Save what is to be done, commit, then do it.
- A database that is away answers 503 with "try again", and the next request works again.
- Errors have a stable code and say what the person can do. No stack trace, query or personal detail.
- A new setting has a documented example, and the application refuses to start without one it needs.
- A published endpoint is not changed under an old phone. Add first, and remove later.
