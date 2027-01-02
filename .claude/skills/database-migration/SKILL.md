---
name: database-migration
description: "Design, write or review a FarmConnect database table, constraint, index, migration, row-level-security policy or database role. Use whenever the schema changes or a query crosses customers or organisations."
---

# Changing the schema

The database is PostgreSQL. Steps are in `server/migrations/`, listed in `server/src/migrate.ts`. The table list in `README.md` is only a wish.

## Every table

- A primary key, `created_at` as `TIMESTAMPTZ`, and real foreign keys. A list of members or items is a table, not JSON, when it is counted, limited or paid.
- Let the database refuse what must never happen: `NOT NULL`, `UNIQUE`, and `CHECK` for a quantity below zero or an unknown state.
- Money is `BIGINT` cents. Weight is whole grams. Never floating point.
- An order line keeps its own copy of the name, unit, price, VAT treatment and commission from the moment of sale.

## Whose row is it?

- What belongs to an organisation has `organization_id NOT NULL`, with `ENABLE` **and** `FORCE ROW LEVEL SECURITY`, and a policy with both `USING` and `WITH CHECK`. Without the second, one can write rows into another.
- What belongs to a person is limited in the same way. An order has two sides: decide what the buyer sees and what each seller sees. One seller never sees another's part.
- The application signs in as a role that owns no tables and is neither a superuser nor `BYPASSRLS`: policies never hold those two back, and an owner could switch them off. Another role migrates.
- A job or payment message has no signed-in person. It finds its record through one narrow function, then works as that record's owner. Never give it a role that sees everything.
- With a pool of connections, set who is asking inside the transaction (`SET LOCAL`), or it leaks to the next person.
- **Say who may make which change**, not only whose row it is. A buyer owns their payment, and must not be able to mark it as paid. Facts that only a job may state belong to its own role, `_worker`. It too works as the row's owner.
- **Better still, leave nothing to say.** What always follows from a change is written by the database with it. Then no program can forget the refund, or make one up.
- Test with the application's own filters removed.

The functions that see past a policy belong to a role nobody signs in as. Each checks for itself who asks, and answers as little as it can.

## Append-only

Ledger, audit and stock-movement rows have no `UPDATE` and no `DELETE` for the application. Each ledger transaction adds up to zero, and the database checks it.

## Migrations

- Never edit one that somebody may have run. Add another. The exception is one that could not finish for them.
- The lists go on from a time that JavaScript read, in milliseconds. Round what the database writes, or rows repeat.
- Old code runs against the new schema during a deployment. Add first, fill in small batches, and remove in a later release.
- Set a lock timeout, and build an index on a large table with `CONCURRENTLY`.
- `FORCE` hides rows from the tables' owner as well. A step that corrects old rows does it as the administrator, and a test runs it on a database that has some.
- Write the way back and run up, down, up on a copy. If going back would lose data, say so and plan a correction forwards instead.
- Look at the real query with `EXPLAIN (ANALYZE)` on a realistic number of rows, as the application's role.

## Traps

- A `CHECK` lets a row through when it comes out as `NULL`.
- Two requests that each read the stock and then write both succeed. Change it in one conditional `UPDATE`, or lock the row.
- Two requests that lock the same rows in another order wait for each other. Lock products by their id, everywhere.
- A function in a policy runs for every row. For a sum over a large table, ask once in a function that sees past the policy.
- Deleting a person must remove personal details and still leave the accounts whole. Keep identity apart from orders and ledger.
- Keep a private seller's exact position in a separate table from the rounded one that search reads.
