import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { OrderView } from "../shared/api.js";
import type { Db } from "../server/src/db.js";
import { migrate } from "../server/src/migrate.js";
import { move } from "../server/src/parts.js";
import { known } from "../client/src/words.js";
import { PEOPLE, seed } from "../server/src/seed.js";
import { MOVES } from "../server/src/states.js";
import { start } from "../server/src/app.js";
import { readConfig } from "../server/src/config.js";
import { saveSettings } from "../server/src/settings.js";
import { database, settings } from "./database.js";
import { again, crate, Market, only, order, paid, type Caller } from "./helpers.js";

// The database alone, with the application's own checks gone.
let market: Market;
let thandi: Caller, nomsa: Caller, yusuf: Caller;
const T = PEOPLE.thandi.id, P = PEOPLE.pieter.id, N = PEOPLE.greenhill.id, Y = PEOPLE.sunrise.id, L = PEOPLE.staff.id;

const ask = (db: Db, who: string | null, sql: string, values: unknown[] = []) => db.as(who, (tx) => tx.rows(sql, values));
const app = (who: string | null, sql: string, values: unknown[] = []) => ask(market.running.db, who, sql, values);
const jobs = (who: string | null, sql: string, values: unknown[] = []) => ask(market.running.jobs, who, sql, values);
const REFUSED = /row-level security|null value|permission denied|may not|not due|does not add up|without the code|only the jobs|violates|does not match|does not change/;
/** Refused out loud, or changing nothing at all. */
/** For a row that may not be added. Without an answer, `nothing` could not tell it from one that was. */
const refused = (work: Promise<unknown[]>) => expect(work).rejects.toThrow(REFUSED);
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
    await refused(app(T, "INSERT INTO disputes (part_id, reason, outcome, decided_at, decided_by, decision_reason, created_at) VALUES ($1, 'r', 'refund_buyer', now(), $2, 'x', now()) RETURNING 1", [only(made.ready).id, L]));
    await refused(app(T, "INSERT INTO dispute_answers (part_id, seller_id, answer, created_at) VALUES ($1, $2, 'I admit it', now()) RETURNING 1", [disputed, N]));
    await refused(app(T, "INSERT INTO order_history (part_id, to_state, by_kind, reason, created_at) VALUES ($1, 'ready', 'seller', 'x', now())", [only(made.ready).id]));
    await refused(app(T, `INSERT INTO payments (id, order_id, buyer_id, amount_cents, currency, state, asked_at, created_at)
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
      for (const table of ["ledger_entries", "ledger_lines", "order_history", "stock_movements", "notices", "audit_events", "dispute_answers", "reconciliations", "refunds", "payouts", "settings", "differences_explained"]) {
        const tries = [`DELETE FROM ${table}`, `UPDATE ${table} SET ${table === "settings" ? "pay_hours = 1" : "created_at = now()"}`, ...(table.startsWith("ledger") ? [`INSERT INTO ${table} (created_at) VALUES (now())`] : [])];
        for (const sql of tries) await expect(db(L, sql), `${name}: ${sql}`).rejects.toThrow(/permission denied/);
      }
    }
    await expect(app(L, "SELECT post('x', $1, 1, $1, now(), '{held,provider}', '{1,-1}', NULL)", [randomUUID()])).rejects.toThrow(/permission denied/);
  });

  test("an entry that does not balance is refused, even from the administrator", async () => {
    await expect(market.look("SELECT post('x', $1, 1, $2, now(), '{held,provider}', '{100,-99}', NULL)", [randomUUID(), made.paid.id])).rejects.toThrow(/does not balance/);
    await expect(market.look("SELECT post('x', $1, 1, $2, now(), '{held}', '{100}', NULL)", [randomUUID(), made.paid.id])).rejects.toThrow(/does not balance/);
  });

  test("nobody writes in another's name, or to a stranger", async () => {
    await refused(app(P, `INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
      SELECT gen_random_uuid(), $1, 'k', 'h', id, 1, now() FROM pickup_points RETURNING 1`, [T]));
    await refused(app(P, "INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, 'seller_ready.buyer', now())", [T, only(made.paid).id]));
    await refused(app(T, "INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, 'Please send money', now())", [N, only(made.paid).id]));
    await nothing(app(T, "UPDATE people SET role = 'staff' RETURNING 1"));
    for (const who of [P, Y]) {
      await nothing(app(who, "UPDATE order_parts SET state = 'cancelled', deadline_at = NULL WHERE id = $1 RETURNING 1", [only(made.paid).id]));
      await nothing(jobs(who, "UPDATE order_parts SET state = 'cancelled', deadline_at = NULL WHERE id = $1 RETURNING 1", [only(made.paid).id]));
      await nothing(jobs(who, "UPDATE payments SET state = 'failed' WHERE id = $1 RETURNING 1", [paymentId]));
    }
  });

  test("an order that does not add up is refused", async () => {
    const product = await crate(nomsa);
    const tryOrder = (total: number, part: number, price: number, take = true, commission = Math.floor(part / 10 + 0.5), name = product.name) => market.running.db.as(T, async (tx) => {
      const [orderId, partId, lineId] = [randomUUID(), randomUUID(), randomUUID()];
      await tx.rows(`INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
        SELECT $1::uuid, $2, $1::text, 'h', id, $3, now() FROM pickup_points`, [orderId, T, total]);
      await tx.rows(`INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at)
        VALUES ($1, $2, $3, $4, 'awaiting_payment', $5, $6, now())`, [partId, orderId, T, N, part, commission]);
      await tx.rows(`INSERT INTO order_lines (id, part_id, buyer_id, seller_id, product_id, name, unit, price_cents, quantity, total_cents, vat_treatment, harvested_on, created_at)
        VALUES ($1, $2, $3, $4, $5, $7, $8, $6, 1, $6, 'seller_not_registered', $9, now())`, [lineId, partId, T, N, product.id, price, name, product.unit, product.harvestedOn]);
      if (take) await tx.rows("SELECT take_stock($1)", [lineId]);
    });
    await expect(tryOrder(1, 1, 1)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(8000, 1, 8000)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(1, 8000, 8000)).rejects.toThrow(/does not add up/);
    await expect(tryOrder(8000, 8000, 8000, false)).rejects.toThrow(/does not add up/);
    // The farmer would get nothing, or have sold something else.
    await expect(tryOrder(8000, 8000, 8000, true, 8000)).rejects.toThrow(/commission does not add up/);
    await expect(tryOrder(8000, 8000, 8000, true, 800, "Gold")).rejects.toThrow(/does not add up/);
    await tryOrder(8000, 8000, 8000);
  });

  test("the functions that see past a policy check for themselves who asks", async () => {
    const ready = only(made.ready).id;
    const [{ code }] = await market.look("SELECT code FROM collection_codes WHERE part_id = $1", [ready]) as [{ code: string }];
    const tryCode = async (who: string) => (await app(who, "SELECT try_code($1, $2, now(), 5, '15 minutes') AS a", [ready, code]))[0]!.a;
    for (const who of [Y, T, P, L]) expect(await tryCode(who)).toBe("not_now");
    for (const who of [Y, P]) {
      expect(await app(who, "SELECT parts_on_hold($1)", [[only(made.paid).id]])).toEqual([]);
      expect(await app(who, "SELECT * FROM names_of($1)", [[T]])).toEqual([]);
      expect(await app(who, "SELECT * FROM ledger_accounts()")).toEqual([]);
    }
    const [line] = await market.look("SELECT id FROM order_lines WHERE part_id = $1", [only(made.paid).id]);
    expect((await app(P, "SELECT take_stock($1) AS ok", [line.id]))[0]!.ok).toBe(false);
    for (const who of [T, N, null]) expect(await app(who, "SELECT * FROM money_problems(0, now())")).toEqual([]);
    for (const sql of ["SELECT work_to_do(now())", "SELECT our_money()", "SELECT payment_buyer(gen_random_uuid())", "SELECT movement_of('payment', gen_random_uuid())", "SELECT must_wait('payout', gen_random_uuid())"]) {
      await expect(app(L, sql)).rejects.toThrow(/permission denied/);
    }
    for (const sql of ["SELECT session_person('x')", "SELECT try_code(gen_random_uuid(), 'x', now(), 1, '1 minute')", "SELECT demo_people()"]) {
      await expect(jobs(T, sql)).rejects.toThrow(/permission denied/);
    }
  });

  test("the change itself refuses whoever is not the seller, the buyer or staff", async () => {
    const tries = [["seller_accepted", "seller", T], ["buyer_cancelled", "buyer", N]] as const;
    for (const [name, by, who] of tries) {
      await expect(market.running.db.as(who, (tx) => move(tx, only(made.paid).id, name, by))).rejects.toThrow("not_possible_now");
    }
  });
});

describe("what belongs to a change is done with it (FC-037)", () => {
  const own = () => paid(market, thandi, [crates[taken++]!, 1]);
  let crates: Awaited<ReturnType<typeof crate>>[], taken = 0;
  beforeAll(async () => { crates = await Promise.all(Array.from({ length: 6 }, () => crate(nomsa))); });
  const facts = async (id: string) => (await market.look(
    `SELECT state, extract(epoch FROM deadline_at - moved_at)::int / 3600 AS hours,
       (SELECT count(*)::int FROM refunds WHERE part_id = p.id) AS refunds, (SELECT count(*)::int FROM payouts WHERE part_id = p.id) AS payouts,
       (SELECT array_agg(reason ORDER BY id) FROM order_history WHERE part_id = p.id) AS history,
       (SELECT count(*)::int FROM collection_codes WHERE part_id = p.id) AS codes FROM order_parts p WHERE id = $1`, [id]))[0];

  test("a farmer who cancels by hand cannot leave out the refund, the history or the stock", async () => {
    const made = await own(), part = only(made).id;
    await app(N, "UPDATE order_parts SET state = 'cancelled' WHERE id = $1", [part]);
    expect(await facts(part)).toEqual({ state: "cancelled", hours: null, refunds: 1, payouts: 0, codes: 0, history: ["ordered", "payment_confirmed", "seller_cancelled"] });
    expect(await market.look("SELECT p.available, p.listed FROM products p JOIN order_lines l ON l.product_id = p.id WHERE l.part_id = $1", [part])).toEqual([{ available: 10, listed: false }]);
  });

  test("nobody chooses a deadline, and the code comes with the acceptance", async () => {
    const part = only(await own()).id;
    await expect(app(N, "UPDATE order_parts SET state = 'accepted', deadline_at = now() + interval '9 years' WHERE id = $1", [part])).rejects.toThrow(/permission denied/);
    await app(N, "UPDATE order_parts SET state = 'accepted' WHERE id = $1", [part]);
    expect(await facts(part)).toMatchObject({ state: "accepted", hours: 48, codes: 1 });
    await app(N, "UPDATE order_parts SET state = 'ready' WHERE id = $1", [part]);
    expect(await facts(part)).toMatchObject({ hours: 48 });
    await expect(app(T, "UPDATE order_parts SET state = 'disputed', deadline_at = now() WHERE id = $1", [part])).rejects.toThrow(/permission denied/);
    await expect(app(T, "UPDATE order_parts SET state = 'disputed' WHERE id = $1", [part])).rejects.toThrow(/without its reason/);
    await thandi.post(`/api/parts/${part}/report`, { reason: "x" });
    expect(await facts(part)).toMatchObject({ state: "disputed", hours: 168 });
    await expect(app(L, "UPDATE order_parts SET state = 'completed' WHERE id = $1", [part])).rejects.toThrow(/without its decision/);
  });

  test("a buyer who was not kept waiting cannot say that they were", async () => {
    const part = only(await own()).id;
    await app(T, "UPDATE order_parts SET state = 'cancelled' WHERE id = $1", [part]);
    expect((await facts(part)).history).toContain("buyer_cancelled");
    const other = only(await own()).id;
    await app(N, "UPDATE order_parts SET state = 'accepted' WHERE id = $1", [other]);
    await expect(app(T, "UPDATE order_parts SET state = 'cancelled' WHERE id = $1", [other])).rejects.toThrow(/may not move/);
  });

  test("staff cannot stop an order that was paid, or say that the bank took it back", async () => {
    const made = await own();
    await expect(app(L, "UPDATE order_parts SET state = 'cancelled' WHERE id = $1", [only(made).id])).rejects.toThrow(/may not stop an order that was paid/);
    await nothing(app(L, "UPDATE payments SET reversal = 'open', reversal_at = now() WHERE order_id = $1 RETURNING 1", [made.id]));
  });

  test("the jobs cannot call an order paid without a payment", async () => {
    await expect(jobs(T, "UPDATE order_parts SET state = 'paid' WHERE id = $1", [only(made.unpaid).id])).rejects.toThrow(/without a payment/);
  });

  test("no false message, history, decision or alert, and nobody reads another's request", async () => {
    const part = only(made.paid).id;
    for (const [db, who] of [[app, T], [app, N], [app, L], [jobs, T]] as const) {
      await refused(db(who, "INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, 'decided_for_seller.seller', now()) RETURNING 1", [N, part]));
      await refused(db(who, "INSERT INTO order_history (part_id, from_state, to_state, by_kind, reason, created_at) VALUES ($1, 'awaiting_payment', 'paid', 'system', 'payment_confirmed', now()) RETURNING 1", [part]));
    }
    const event = (db: typeof app, who: string, kind: string, by: string) =>
      refused(db(who, "INSERT INTO audit_events (person_id, kind, detail, created_at) VALUES ($1, $2, 'x', now())", [by, kind]));
    for (const who of [T, N]) await event(app, who, "staff_loss", who);
    await event(app, T, "role_refused", P);
    await event(app, L, "message_for_unknown_payment", L);
    await event(jobs, T, "staff_loss", T);
    await market.look("INSERT INTO audit_events (kind, detail, created_at) VALUES ('message_for_unknown_payment', 'x', now())");
    const [alert] = await market.look("SELECT max(id) AS id FROM audit_events");
    for (const who of [T, N]) await refused(app(who, "INSERT INTO alerts_seen (event_id, person_id, note, created_at) VALUES ($1, $2, 'x', now()) RETURNING 1", [alert.id, who]));
    const product = await crate(nomsa);
    await nomsa.post(`/api/my/products/${product.id}/stock`, { version: 1, available: 3, reason: "x" }, { "idempotency-key": randomUUID() });
    expect((await app(N, "SELECT 1 FROM done_requests")).length).toBe(1);
    expect(await app(Y, "SELECT 1 FROM done_requests")).toEqual([]);
  });

  test("only staff settle a payment outside, and never one in rand", async () => {
    for (const who of [T, N]) await nothing(app(who, "UPDATE payments SET reversal_at = now() RETURNING 1"));
    for (const who of [T, L]) {
      await nothing(app(who, "UPDATE payments SET state = 'failed', outside_at = now() WHERE order_id = $1 RETURNING 1", [made.paid.id]));
      await nothing(app(who, "UPDATE payments SET outside_at = now() WHERE id = $1 RETURNING 1", [paymentId]));
    }
  });

  test("a refund or payout that is not due is refused, whoever writes it", async () => {
    const [pay] = await market.look("SELECT id FROM payments WHERE order_id = $1", [made.paid.id]);
    const refund = (part: string | null, cents: number, from = pay.id, order = made.paid.id) => market.look(
      `INSERT INTO refunds (id, payment_id, order_id, buyer_id, part_id, amount_cents, state, next_try_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'requested', now(), now())`, [randomUUID(), from, order, T, part, cents]);
    for (const [part, cents] of [[null, 8000], [only(made.paid).id, 8000], [only(made.cancelled).id, 8000]] as const) {
      await expect(refund(part, cents)).rejects.toThrow(/not due/);
    }
    // Held, then given back whole. Once more would be more than came.
    const [whole] = await market.look("SELECT payment_id AS id, order_id, part_id, amount_cents FROM refunds WHERE part_id IS NOT NULL LIMIT 1");
    await expect(refund(whole.part_id, whole.amount_cents, whole.id, whole.order_id)).rejects.toThrow(/not due/);
    const payout = (order: string, seller: string, cents: number) => market.look(
      `INSERT INTO payouts (id, order_id, part_id, seller_id, amount_cents, state, next_try_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'requested', now(), now())`, [randomUUID(), order, only(made.completed).id, seller, cents]);
    for (const [order, seller, cents] of [[made.paid.id, N, 7200], [made.completed.id, Y, 7200], [made.completed.id, N, 8000]] as const) {
      await expect(payout(order, seller, cents)).rejects.toThrow(/not due/);
    }
    // It is due, and it was paid already.
    await expect(payout(made.completed.id, N, 7200)).rejects.toThrow(/payouts_part_id_key/);
  });

  test.each([["past its last day", "harvested_on = '2020-01-01', sell_until = '2020-01-02'"], ["taken off sale", "listed = false, harvested_on = '2020-01-01'"]])(
    "food %s is not taken from the stock either", async (_, change) => {
    const product = await crate(nomsa);
    await market.look(`UPDATE products SET ${change} WHERE id = $1`, [product.id]);
    const taken = market.running.db.as(T, async (tx) => {
      const [orderId, partId, lineId] = [randomUUID(), randomUUID(), randomUUID()];
      await tx.rows("INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at) SELECT $1, $2, $3, 'h', id, 8000, now() FROM pickup_points", [orderId, T, orderId]);
      await tx.rows("INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at) VALUES ($1, $2, $3, $4, 'awaiting_payment', 8000, 800, now())", [partId, orderId, T, N]);
      await tx.rows("INSERT INTO order_lines (id, part_id, buyer_id, seller_id, product_id, name, unit, price_cents, quantity, total_cents, vat_treatment, harvested_on, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 8000, 1, 8000, 'seller_not_registered', '2020-01-01', now())",
        [lineId, partId, T, N, product.id, product.name, product.unit]);
      const row = await tx.one("SELECT take_stock($1) AS ok", [lineId]);
      throw new Error(`took: ${row!.ok}`);
    });
    await expect(taken).rejects.toThrow("took: false");
  });

  test("staff accept only a difference that was found", async () => {
    await expect(app(L, "INSERT INTO differences_explained (what, ref, cents, person_id, note, created_at) VALUES ('payout', 'x', 1, $1, 'x', now())", [L])).rejects.toThrow(/does not add up/);
  });

  test("two who wait for each other: the one that the database ends begins again, and not for ever", async () => {
    const deadlock = Object.assign(new Error("deadlock detected"), { code: "40P01" });
    let tries = 0;
    expect(await market.running.db.as(T, async () => { if (++tries < 3) throw deadlock; return "done"; })).toBe("done");
    await expect(market.running.db.as(T, async () => { tries++; throw deadlock; })).rejects.toThrow("deadlock");
    expect(tries).toBe(7);
  });

  test("nobody waits for ever for a lock or an answer", async () => {
    for (const db of [app, jobs]) {
      const [row] = await db(null, "SELECT current_setting('lock_timeout') AS l, current_setting('statement_timeout') AS s, current_setting('idle_in_transaction_session_timeout') AS i");
      expect(row).toEqual({ l: "5s", s: "15s", i: "30s" });
    }
  });

  test("every message that a change brings has a sentence", async () => {
    const rows = await market.look("SELECT DISTINCT name || '.' || who AS key FROM part_moves, unnest(tells) AS who");
    expect(rows.length).toBeGreaterThan(15);
    const more = ["reminder_paid.seller", "reminder_accepted.buyer", "reminder_accepted.seller", "reminder_ready.buyer", "reminder_disputed.seller", "payment_on_hold.seller", "payment_is_back.seller"];
    expect([...rows.map((row) => row.key), ...more].filter((key) => !known(`notice.${key}`))).toEqual([]);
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
    // An order with a held payment and another one begun beside it, and a payout that was sent.
    const [o2, p2, held, second, o3, p3, sent] = Array.from({ length: 7 }, () => randomUUID());
    await client.query(`
      INSERT INTO orders SELECT '${o2}', '${T}', 'k2', 'h', id, 8000, now() FROM pickup_points;
      INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at) VALUES ('${p2}', '${o2}', '${T}', '${N}', 'expired', 8000, 800, now());
      INSERT INTO payments (id, order_id, buyer_id, amount_cents, currency, state, asked_at, created_at) VALUES
        ('${held}', '${o2}', '${T}', 8000, 'ZAR', 'held', now(), now()), ('${second}', '${o2}', '${T}', 8000, 'ZAR', 'waiting', now(), now());
      INSERT INTO pretend_provider.payments (id, amount_cents, currency, state, fee_cents) VALUES ('${held}', 7900, 'ZAR', 'paid', 337), ('${y}', 8000, 'ZAR', 'paid', 340);
      INSERT INTO orders SELECT '${o3}', '${T}', 'k3', 'h', id, 8000, now() FROM pickup_points;
      INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at) VALUES ('${p3}', '${o3}', '${T}', '${N}', 'completed', 8000, 800, now());
      INSERT INTO payouts (id, order_id, part_id, seller_id, amount_cents, state, next_try_at, created_at) VALUES ('${sent}', '${o3}', '${p3}', '${N}', 7200, 'sent', now(), '2026-12-01');
      INSERT INTO pretend_provider.transfers VALUES ('${sent}', 'payout', 7200, now());`);
    await migrate(old.adminUrl, old.roles, old.passwords);
    expect((await client.query("SELECT received_cents::int, fee_cents::int FROM payments WHERE id = $1", [y])).rows).toEqual([{ received_cents: 8000, fee_cents: 340 }]);
    expect((await client.query("SELECT state FROM payments WHERE id = $1", [second])).rows).toEqual([{ state: "failed" }]);
    expect((await client.query("SELECT sent_at = created_at AS same FROM payouts")).rows).toEqual([{ same: true }]);
    expect((await client.query("SELECT state, tries FROM refunds")).rows).toEqual([{ state: "requested", tries: 5 }]);
    // And the server goes on from there: the held payment goes back whole.
    const config = readConfig(settings(old, { WORK_SECONDS: "0" }));
    await saveSettings(old.adminUrl, config);
    const running = await start(config);
    try {
      await running.worker.work();
      expect((await client.query("SELECT state, received_cents::int FROM payments WHERE id = $1", [held])).rows).toEqual([{ state: "held", received_cents: 7900 }]);
      await running.clock.skip(49);
      await running.worker.work();
      expect((await client.query("SELECT amount_cents::int, state FROM refunds WHERE payment_id = $1", [held])).rows).toEqual([{ amount_cents: 7900, state: "sent" }]);
    } finally {
      await running.stop();
    }
    await client.end();
  } finally {
    await old.drop();
  }
});
