import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { OrderView } from "../shared/api.js";
import type { Db } from "../server/src/db.js";
import { migrate } from "../server/src/migrate.js";
import { move } from "../server/src/parts.js";
import { readConfig } from "../server/src/config.js";
import { PEOPLE, seed } from "../server/src/seed.js";
import { MOVES } from "../server/src/states.js";
import { database, settings } from "./database.js";
import { again, crate, Market, only, order, paid, type Caller } from "./helpers.js";

// The database alone, with the application's own checks gone.
let market: Market;
let thandi: Caller, nomsa: Caller, yusuf: Caller;
const T = PEOPLE.thandi.id, P = PEOPLE.pieter.id, N = PEOPLE.greenhill.id, Y = PEOPLE.sunrise.id, L = PEOPLE.staff.id;

const ask = (db: Db, who: string | null, sql: string, values: unknown[] = []) => db.as(who, (tx) => tx.rows(sql, values));
const app = (who: string | null, sql: string, values: unknown[] = []) => ask(market.running.db, who, sql, values);
const jobs = (who: string | null, sql: string, values: unknown[] = []) => ask(market.running.jobs, who, sql, values);
const REFUSED = /row-level security|permission denied|may not|not due|does not add up|without the code|only the jobs|violates|does not match|does not change/;
/** Refused out loud, or changing nothing at all. */
const nothing = async (work: Promise<unknown[]>) => {
  const rows = await work.catch((error: Error) => { expect(error.message).toMatch(REFUSED); return []; });
  expect(rows).toEqual([]);
};

const made = {} as Record<"unpaid" | "paid" | "ready" | "cancelled" | "completed" | "disputed" | "two", OrderView>;
let paymentId: string;

beforeAll(async () => {
  market = await Market.open();
  [thandi, nomsa, yusuf] = await Promise.all(
    (["thandi", "greenhill", "sunrise"] as const).map((who) => market.signIn(who))) as [Caller, Caller, Caller];
  const until = async (state: "ready" | "fulfilled") => {
    const one = await paid(market, thandi, [await crate(nomsa), 1]);
    const path = `/api/parts/${only(one).id}`;
    await nomsa.post(`${path}/accept`);
    await nomsa.post(`${path}/ready`);
    if (state === "fulfilled") await nomsa.post(`${path}/collect`, { code: only(await again(thandi, one.id)).code });
    return one;
  };
  made.completed = await until("fulfilled");
  await market.skip(24);
  made.disputed = await until("ready");
  await thandi.post(`/api/parts/${only(made.disputed).id}/report`, { reason: "Nobody there" });
  await nomsa.post(`/api/parts/${only(made.disputed).id}/answer`, { answer: "I was there" });
  made.cancelled = await paid(market, thandi, [await crate(nomsa), 1]);
  await thandi.post(`/api/parts/${only(made.cancelled).id}/cancel`);
  made.ready = await until("ready");
  made.paid = await paid(market, thandi, [await crate(nomsa), 1]);
  made.two = await paid(market, thandi, [await crate(nomsa), 1], [await crate(yusuf), 1]);
  made.unpaid = await order(thandi, [await crate(nomsa), 1]);
  ({ body: { paymentId } } = await thandi.post(`/api/orders/${made.unpaid.id}/pay`));
  await thandi.post("/api/disputes/x/decide", {}); // refused, and so in the audit trail
  await market.work();
});
afterAll(() => market?.close());

const PRIVATE = ["people", "orders", "order_parts", "order_lines", "collection_codes", "order_history", "stock_movements", "disputes",
  "dispute_answers", "payments", "payment_messages", "refunds", "payouts", "ledger_entries", "ledger_lines", "notices", "audit_events"];

describe("reading", () => {
  test("every private table has something in it, or the next tests prove nothing", async () => {
    for (const table of PRIVATE) expect([table, (await market.look(`SELECT 1 FROM ${table} LIMIT 1`)).length]).toEqual([table, 1]);
  });

  test("a stranger sees none of it", async () => {
    for (const table of PRIVATE) {
      for (const db of [market.running.db, market.running.jobs]) {
        const rows = await ask(db, null, `SELECT 1 FROM ${table}`).catch((error: Error) => {
          expect(error.message).toMatch(/permission denied/);
          return [];
        });
        expect([table, rows.length]).toEqual([table, 0]);
      }
    }
    await expect(app(null, "SELECT 1 FROM sessions")).rejects.toThrow(/permission denied/);
  });

  // Pieter bought nothing, and Yusuf has a part in one order only.
  test("a customer with nothing sees nothing, in every table", async () => {
    for (const table of PRIVATE.filter((one) => one !== "people")) {
      expect([table, (await app(P, `SELECT 1 FROM ${table}`)).length]).toEqual([table, 0]);
    }
  });

  test("a farmer sees their own part, and nobody else's", async () => {
    const own = made.two.parts.find((part) => part.farmName === "Sonop Eggs")!.id;
    for (const table of ["order_lines", "order_history", "notices"]) {
      const rows = await app(Y, `SELECT DISTINCT part_id FROM ${table}`);
      expect([table, rows]).toEqual([table, [{ part_id: own }]]);
    }
    expect(await app(Y, "SELECT id FROM order_parts")).toEqual([{ id: own }]);
    for (const table of ["orders", "payments", "payment_messages", "collection_codes", "disputes", "dispute_answers", "refunds", "payouts", "ledger_lines", "audit_events"]) {
      expect([table, (await app(Y, `SELECT 1 FROM ${table}`)).length]).toEqual([table, 0]);
    }
    // Nomsa sold in all of them, and still not the order, its payment or the code.
    for (const table of ["orders", "payments", "collection_codes"]) expect((await app(N, `SELECT 1 FROM ${table}`)).length).toBe(0);
    expect((await app(N, "SELECT 1 FROM ledger_lines WHERE account <> 'seller_owed'")).length).toBe(0);
  });

  test("something off sale is seen by its farmer only", async () => {
    const product = await crate(nomsa);
    await nomsa.post(`/api/my/products/${product.id}/listing`, { listed: false });
    const see = async (who: string | null) => (await app(who, "SELECT 1 FROM products WHERE id = $1", [product.id])).length;
    expect([await see(N), await see(Y), await see(T), await see(null)]).toEqual([1, 0, 0, 0]);
  });
});

describe("writing: each side only its own facts", () => {
  test("a buyer", async () => {
    const part = only(made.unpaid).id, disputed = only(made.disputed).id;
    await nothing(app(T, "UPDATE payments SET state = 'paid', paid_at = now() WHERE id = $1 RETURNING 1", [paymentId]));
    await nothing(app(T, "UPDATE order_parts SET state = 'completed', deadline_at = NULL WHERE id = $1 RETURNING 1", [part]));
    await nothing(app(T, "UPDATE order_parts SET state = 'paid' WHERE id = $1 RETURNING 1", [part]));
    await nothing(app(T, "UPDATE order_parts SET deadline_at = now() + interval '9 years' WHERE id = $1 RETURNING 1", [part]));
    await nothing(app(T, "UPDATE order_parts SET state = 'accepted' WHERE id = $1 RETURNING 1", [only(made.paid).id]));
    await nothing(app(T, "UPDATE disputes SET outcome = 'refund_buyer', decided_by = $2, decision_reason = 'x', decided_at = now() WHERE part_id = $1 RETURNING 1", [disputed, L]));
    await nothing(app(T, "INSERT INTO disputes (part_id, reason, outcome, decided_at, decided_by, decision_reason, created_at) VALUES ($1, 'r', 'refund_buyer', now(), $2, 'x', now()) RETURNING 1", [only(made.ready).id, L]));
    await nothing(app(T, "INSERT INTO dispute_answers (part_id, seller_id, answer, created_at) VALUES ($1, $2, 'I admit it', now()) RETURNING 1", [disputed, N]));
    await nothing(app(T, "INSERT INTO order_history (part_id, to_state, by_kind, reason, created_at) VALUES ($1, 'ready', 'seller', 'x', now())", [only(made.ready).id]));
    await nothing(app(T, `INSERT INTO payments (id, order_id, buyer_id, amount_cents, currency, state, asked_at, created_at)
      VALUES ($1, $2, $3, 1, 'ZAR', 'failed', now(), now())`, [randomUUID(), made.paid.id, T]));
  });

  test("a buyer who reports a problem cannot decide it at once", async () => {
    await expect(market.running.db.as(T, async (tx) => {
      await tx.rows("UPDATE order_parts SET state = 'disputed' WHERE id = $1", [only(made.ready).id]);
      await tx.rows("INSERT INTO disputes (part_id, reason, outcome, decided_at, decided_by, decision_reason, created_at) VALUES ($1, 'r', 'refund_buyer', now(), $2, 'x', now())",
        [only(made.ready).id, L]);
    })).rejects.toThrow(/row-level security/);
  });

  test("a payment that came never un-comes, and the bank's part and the staff's part stay apart", async () => {
    const [{ id }] = await market.look("SELECT id FROM payments WHERE order_id = $1", [made.paid.id]);
    for (const change of ["state = 'failed'", "state = 'waiting'", "state = 'held'"]) {
      await expect(jobs(T, `UPDATE payments SET ${change} WHERE id = $1`, [id])).rejects.toThrow(/may not go from paid/);
    }
    await expect(jobs(T, "UPDATE payments SET received_cents = 1 WHERE id = $1", [id])).rejects.toThrow(/does not change|violates/);
    await expect(jobs(T, "UPDATE payments SET reversal = 'loss' WHERE id = $1", [id])).rejects.toThrow(/reversal may not go/);
    await nothing(app(L, "UPDATE payments SET reversal = 'open' WHERE id = $1 RETURNING 1", [id]));
  });

  test("a farmer", async () => {
    const ready = only(made.ready).id;
    await nothing(app(N, "UPDATE order_parts SET state = 'fulfilled' WHERE id = $1 RETURNING 1", [ready]));
    await nothing(app(N, "UPDATE order_parts SET handover_at = now() WHERE id = $1 RETURNING 1", [ready]));
    await nothing(app(N, "UPDATE order_parts SET state = 'completed', deadline_at = NULL WHERE id = $1 RETURNING 1", [ready]));
    await nothing(app(N, "UPDATE order_parts SET state = 'completed', deadline_at = NULL WHERE id = $1 RETURNING 1", [only(made.disputed).id]));
    await nothing(app(N, "UPDATE disputes SET outcome = 'pay_seller', decided_by = $2, decision_reason = 'x', decided_at = now() WHERE part_id = $1 RETURNING 1", [only(made.disputed).id, N]));
    await nothing(app(N, "UPDATE products SET available = available + 5 WHERE seller_id = $1 RETURNING 1", [N]));
    await nothing(app(N, "UPDATE products SET price_cents = 1 RETURNING 1"));
  });

  test("refunds: only what is due, from the payment that it is for", async () => {
    const [payment] = await market.look("SELECT id FROM payments WHERE order_id = $1", [made.paid.id]);
    const refund = (db: typeof app, who: string, part: string | null, cents: number, by: string = T, orderId = made.paid.id, from = payment.id) => nothing(db(who,
      `INSERT INTO refunds (id, payment_id, order_id, buyer_id, part_id, amount_cents, state, next_try_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'requested', now(), now())`, [randomUUID(), from, orderId, by, part, cents]));
    for (const db of [app, jobs]) {
      await refund(db, T, null, 8000);
      await refund(db, T, null, 800000);
      await refund(db, T, only(made.paid).id, 8000);
      await refund(db, T, only(made.cancelled).id, 8000, T, made.cancelled.id); // the payment of another order
      await refund(db, P, null, 999, P);
      await refund(db, P, null, 999, T);
    }
    expect(await market.look("SELECT 1 FROM refunds WHERE payment_id = $1", [payment.id])).toEqual([]);
  });

  test("payouts: only when the order is completed, once, for the right amount, and never by a buyer or farmer", async () => {
    const payout = (db: typeof app, who: string, from: OrderView, cents: number) => nothing(db(who,
      `INSERT INTO payouts (id, order_id, part_id, seller_id, amount_cents, state, next_try_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'requested', now(), now())`, [randomUUID(), from.id, only(from).id, N, cents]));
    for (const who of [T, N, P, L]) await payout(app, who, made.paid, 7200);
    await payout(jobs, T, made.paid, 7200);
    await payout(jobs, T, made.completed, 7200);
    // Even on the day that the payout itself was forgotten.
    await market.look("ALTER TABLE payouts DISABLE TRIGGER USER");
    const [row] = await market.look("DELETE FROM payouts WHERE part_id = $1 RETURNING *", [only(made.completed).id]);
    await market.look("ALTER TABLE payouts ENABLE TRIGGER USER");
    await payout(jobs, T, made.completed, 8000);
    for (const who of [T, N]) await payout(app, who, made.completed, 7200);
    await market.look("ALTER TABLE payouts DISABLE TRIGGER USER");
    await market.look("INSERT INTO payouts SELECT (jsonb_populate_record(NULL::payouts, $1)).*", [JSON.stringify(row)]);
    await market.look("ALTER TABLE payouts ENABLE TRIGGER USER");
  });

  test("nobody writes the ledger, and nobody changes what has happened", async () => {
    for (const [name, db] of [["app", app], ["jobs", jobs]] as const) {
      for (const table of ["ledger_entries", "ledger_lines", "order_history", "stock_movements", "notices", "audit_events", "dispute_answers", "reconciliations"]) {
        const tries = [`DELETE FROM ${table}`, `UPDATE ${table} SET created_at = now()`, ...(table.startsWith("ledger") ? [`INSERT INTO ${table} (created_at) VALUES (now())`] : [])];
        for (const sql of tries) await expect(db(L, sql), `${name}: ${sql}`).rejects.toThrow(/permission denied/);
      }
    }
    await expect(app(L, "SELECT post('x', $1, $1, now(), '{held,provider}', '{1,-1}', NULL)", [randomUUID()])).rejects.toThrow(/permission denied/);
  });

  test("an entry that does not balance is refused, even from the administrator", async () => {
    await expect(market.look("SELECT post('x', $1, $2, now(), '{held,provider}', '{100,-99}', NULL)", [randomUUID(), made.paid.id])).rejects.toThrow(/does not balance/);
    await expect(market.look("SELECT post('x', $1, $2, now(), '{held}', '{100}', NULL)", [randomUUID(), made.paid.id])).rejects.toThrow(/does not balance/);
  });

  test("nobody writes in another's name, or to a stranger", async () => {
    await nothing(app(P, `INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
      SELECT gen_random_uuid(), $1, 'k', 'h', id, 1, now() FROM pickup_points RETURNING 1`, [T]));
    await nothing(app(P, "INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, 'seller_ready.buyer', now())", [T, only(made.paid).id]));
    await nothing(app(T, "INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, 'Please send money', now())", [N, only(made.paid).id]));
    await nothing(app(T, "UPDATE people SET role = 'staff' RETURNING 1"));
    for (const who of [P, Y]) {
      await nothing(app(who, "UPDATE order_parts SET state = 'cancelled', deadline_at = NULL WHERE id = $1 RETURNING 1", [only(made.paid).id]));
      await nothing(jobs(who, "UPDATE order_parts SET state = 'cancelled', deadline_at = NULL WHERE id = $1 RETURNING 1", [only(made.paid).id]));
      await nothing(jobs(who, "UPDATE payments SET state = 'failed' WHERE id = $1 RETURNING 1", [paymentId]));
    }
  });

  test("an order that does not add up is refused", async () => {
    const product = await crate(nomsa);
    const tryOrder = (total: number, part: number, price: number, take = true) => market.running.db.as(T, async (tx) => {
      const [orderId, partId, lineId] = [randomUUID(), randomUUID(), randomUUID()];
      await tx.rows(`INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
        SELECT $1::uuid, $2, $1::text, 'h', id, $3, now() FROM pickup_points`, [orderId, T, total]);
      await tx.rows(`INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, deadline_at, created_at)
        VALUES ($1, $2, $3, $4, 'awaiting_payment', $5, 0, now() + interval '1 hour', now())`, [partId, orderId, T, N, part]);
      await tx.rows(`INSERT INTO order_lines (id, part_id, buyer_id, seller_id, product_id, name, unit, price_cents, quantity, total_cents, vat_treatment, harvested_on, created_at)
        VALUES ($1, $2, $3, $4, $5, 'x', 'x', $6, 1, $6, 'seller_not_registered', '2026-12-31', now())`, [lineId, partId, T, N, product.id, price]);
      if (take) await tx.rows("SELECT take_stock($1, '2026-12-31', now())", [lineId]);
    });
    await expect(tryOrder(1, 1, 1)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(8000, 1, 8000)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(1, 8000, 8000)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(8000, 8000, 8000, false)).rejects.toThrow(/does not add up/);
    await tryOrder(8000, 8000, 8000);
  });

  test("the functions that see past a policy check for themselves who asks", async () => {
    const ready = only(made.ready).id;
    const [{ code }] = await market.look("SELECT code FROM collection_codes WHERE part_id = $1", [ready]) as [{ code: string }];
    const tryCode = async (who: string) => (await app(who, "SELECT try_code($1, $2, now(), 5, '15 minutes') AS a", [ready, code]))[0]!.a;
    for (const who of [Y, T, P, L]) expect(await tryCode(who)).toBe("not_now");
    for (const who of [Y, P]) {
      await expect(app(who, "SELECT return_stock($1, false, now())", [only(made.cancelled).id])).rejects.toThrow(/cannot be returned/);
      expect((await app(who, "SELECT payment_of_part($1) AS id", [only(made.paid).id]))[0]!.id).toBeNull();
    }
    const [line] = await market.look("SELECT id FROM order_lines WHERE part_id = $1", [only(made.paid).id]);
    expect((await app(P, "SELECT take_stock($1, '2026-12-31', now()) AS ok", [line.id]))[0]!.ok).toBe(false);
    for (const who of [T, N, null]) expect(await app(who, "SELECT * FROM money_problems(0)")).toEqual([]);
    for (const sql of ["SELECT work_to_do(now())", "SELECT our_money()", "SELECT payment_buyer(gen_random_uuid())"]) {
      await expect(app(L, sql)).rejects.toThrow(/permission denied/);
    }
    for (const sql of ["SELECT session_person('x')", "SELECT try_code(gen_random_uuid(), 'x', now(), 1, '1 minute')", "SELECT demo_people()"]) {
      await expect(jobs(T, sql)).rejects.toThrow(/permission denied/);
    }
  });

  test("the change itself refuses whoever is not the seller, the buyer or staff", async () => {
    const config = readConfig(settings(market.database));
    const tries = [["seller_accepted", "seller", T], ["buyer_cancelled", "buyer", N]] as const;
    for (const [name, by, who] of tries) {
      await expect(market.running.db.as(who, (tx) => move(tx, config, new Date(), only(made.paid).id, name, by))).rejects.toThrow("not_possible_now");
    }
  });
});

describe("how it is built", () => {
  test("both roles are ordinary ones that own nothing", async () => {
    const { app: one, worker: two } = market.database.roles;
    expect(await market.look("SELECT DISTINCT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = ANY($1)", [[one, two]]))
      .toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
    expect(await market.look("SELECT relname FROM pg_class WHERE relkind = 'r' AND pg_get_userbyid(relowner) = ANY($1)", [[one, two]])).toEqual([]);
  });

  test("no table was made without policies", async () => {
    const open = await market.look(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'farmconnect'::regnamespace
         AND NOT (relrowsecurity AND relforcerowsecurity) ORDER BY relname`);
    // Places everybody may see, and the demo's own clock.
    expect(open.map((row) => row.relname)).toEqual(["demo_clock", "pickup_points"]);
  });

  test("no function may be called by everybody", async () => {
    expect(await market.look(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'farmconnect'::regnamespace
         AND EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) WHERE grantee = 0)`)).toEqual([]);
  });

  test("the database and the code have the same list of changes", async () => {
    const rows = await market.look("SELECT name, from_state, to_state, by_kind FROM part_moves");
    const ours = Object.entries(MOVES).flatMap(([name, { from, to, by }]) =>
      from.flatMap((state) => by.map((who) => `${name} ${state} ${to} ${who}`)));
    expect(rows.map((row) => `${row.name} ${row.from_state} ${row.to_state} ${row.by_kind}`).sort()).toEqual(ours.sort());
  });

  test("waiting work is found without reading whole tables", async () => {
    const plan = await market.running.jobs.as(T, async (tx) => {
      await tx.rows("SET LOCAL enable_seqscan = off");
      return tx.rows("EXPLAIN SELECT id FROM order_parts WHERE deadline_at IS NOT NULL AND least(remind_at, deadline_at) <= now() ORDER BY least(remind_at, deadline_at) LIMIT 50");
    });
    expect(JSON.stringify(plan)).toContain("order_parts_due");
  });
});

test("a database from before the audit is brought up to date, with its money intact", async () => {
  const old = await database();
  try {
    await migrate(old.adminUrl, old.roles, old.passwords, ["001_first_journey"]);
    await seed(old.adminUrl);
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: old.adminUrl, options: "-c search_path=farmconnect" });
    await client.connect();
    const [o, p, y, e, r] = Array.from({ length: 5 }, () => randomUUID());
    await client.query(`
      INSERT INTO orders SELECT '${o}', '${T}', 'k', 'h', id, 8000, now() FROM pickup_points;
      INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at) VALUES ('${p}', '${o}', '${T}', '${N}', 'cancelled', 8000, 800, now());
      INSERT INTO payments (id, order_id, buyer_id, amount_cents, currency, state, used, asked_at, created_at) VALUES ('${y}', '${o}', '${T}', 8000, 'ZAR', 'paid', true, now(), now());
      BEGIN;
      INSERT INTO ledger_entries VALUES ('${e}', 'paid:${y}', 'paid', '${o}', now());
      INSERT INTO ledger_lines (entry_id, account, amount_cents, created_at) VALUES ('${e}', 'provider', 7660, now()), ('${e}', 'provider_fee', 340, now()), ('${e}', 'held', -8000, now());
      COMMIT;
      INSERT INTO refunds (id, payment_id, order_id, buyer_id, part_id, amount_cents, state, tries, next_try_at, created_at) VALUES ('${r}', '${y}', '${o}', '${T}', '${p}', 8000, 'stuck', 5, now(), now());`);
    await migrate(old.adminUrl, old.roles, old.passwords);
    expect((await client.query("SELECT received_cents::int, fee_cents::int FROM payments")).rows).toEqual([{ received_cents: 8000, fee_cents: 340 }]);
    expect((await client.query("SELECT state, tries FROM refunds")).rows).toEqual([{ state: "requested", tries: 5 }]);
    await client.end();
  } finally {
    await old.drop();
  }
});
