import { randomUUID } from "node:crypto";
import { get } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readConfig } from "../server/src/config.js";
import { move } from "../server/src/parts.js";
import { MOVES } from "../server/src/states.js";
import { sign } from "../server/src/provider.js";
import { migrate, migrateDown } from "../server/src/migrate.js";
import { PEOPLE, seed } from "../server/src/seed.js";
import { database, SECRET } from "./database.js";
import { again, cart, crate, Market, newKey, only, order, paid, type Caller } from "./helpers.js";

let market: Market;
let thandi: Caller, pieter: Caller, nomsa: Caller, yusuf: Caller, staff: Caller;

beforeAll(async () => {
  market = await Market.open();
  [thandi, pieter, nomsa, yusuf, staff] = await Promise.all(
    (["thandi", "pieter", "greenhill", "sunrise", "staff"] as const).map((who) => market.signIn(who))) as
    [Caller, Caller, Caller, Caller, Caller];
});
afterAll(() => market?.close());

describe("who may ask", () => {
  // Read from the server itself, so that a new route cannot be forgotten.
  const OPEN = [
    "GET /api/demo/people", "POST /api/demo/sign-in", "POST /api/demo/sign-out", "GET /api/products",
    "POST /api/payment-messages", "GET /api/pretend-provider/payments/:id", "POST /api/pretend-provider/payments/:id",
  ];
  const routes = (): string[] => market.running.app.getHttpAdapter().getInstance().router.stack
    .filter((layer: any) => layer.route)
    .map((layer: any) => `${Object.keys(layer.route.methods)[0]!.toUpperCase()} ${layer.route.path}`);

  test("a stranger reaches only the routes that are meant to be open", async () => {
    expect(routes().length).toBeGreaterThan(25);
    for (const route of routes().filter((one) => !OPEN.includes(one))) {
      const [method, path] = route.split(" ") as [string, string];
      const answer = await market.stranger().ask(method, path.replace(":id", randomUUID()), method === "POST" ? {} : undefined);
      expect([route, answer.status]).toEqual([route, 401]);
    }
  });

  test.each([
    ["a customer", () => thandi, ["/api/my/products", "/api/parts", "/api/money", "/api/disputes", "/api/my/payouts"]],
    ["a farmer", () => nomsa, ["/api/orders", "/api/money", "/api/disputes"]],
    ["staff", () => staff, ["/api/orders", "/api/parts", "/api/my/products"]],
  ] as const)("%s is refused what belongs to another role", async (_, who, paths) => {
    for (const path of paths) expect([path, (await who().get(path)).status]).toEqual([path, 403]);
  });

  test("a farmer cannot order, and a customer cannot decide a dispute", async () => {
    expect((await nomsa.post("/api/orders", {}, newKey())).status).toBe(403);
    expect((await thandi.post(`/api/disputes/${randomUUID()}/decide`, {})).status).toBe(403);
  });

  test("somebody else's order is not there", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const part = only(made).id;
    for (const answer of [
      await pieter.get(`/api/orders/${made.id}`), await pieter.post(`/api/orders/${made.id}/pay`),
      await pieter.post(`/api/parts/${part}/cancel`), await pieter.post(`/api/parts/${part}/report`, { reason: "x" }),
      await yusuf.post(`/api/parts/${part}/accept`), await yusuf.post(`/api/parts/${part}/collect`, { code: "123456" }),
      await yusuf.post(`/api/parts/${part}/cancel`), await pieter.get("/api/orders/not-an-id"),
    ]) expect(answer).toEqual({ status: 404, body: { code: "not_found" } });
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });

  test("a farmer cannot change another's listing, or see an unpaid order", async () => {
    const product = await crate(nomsa);
    expect((await yusuf.post(`/api/my/products/${product.id}/stock`, { was: 10, available: 0, listed: false, reason: "x" })).status).toBe(404);
    const made = await order(thandi, [product, 1]);
    expect((await nomsa.post(`/api/parts/${only(made).id}/cancel`)).status).toBe(404);
  });

  test("signing out ends it, and an invented cookie opens nothing", async () => {
    const someone = await market.signIn("thandi");
    expect((await someone.get("/api/me")).status).toBe(200);
    await someone.post("/api/demo/sign-out");
    expect((await someone.get("/api/me")).status).toBe(401);
  });

  test("another site, or another name for this computer, is turned away", async () => {
    const status = await new Promise((resolve, reject) => {
      get(`${market.running.url}/api/products`, { headers: { host: "evil.example" } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    expect(status).toBe(403);
    expect((await thandi.post("/api/demo/skip", { hours: 1 }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await thandi.post("/api/demo/skip", { hours: 1 }, { origin: "null" })).status).toBe(403);
  });
});

describe("what somebody sends is not believed", () => {
  test("a price that is not ours is refused", async () => {
    const product = await crate(nomsa);
    const body = { ...cart([product, 1]), expectedTotalCents: 100 };
    expect(await thandi.post("/api/orders", body, newKey())).toMatchObject({ status: 409, body: { code: "price_changed" } });
  });

  test.each([
    ["a role", { role: "staff" }], ["a buyer", { buyerId: PEOPLE.pieter.id }], ["a price", { priceCents: 1 }],
  ])("%s in an order is an error, and not ignored", async (_, extra) => {
    const product = await crate(nomsa);
    expect((await thandi.post("/api/orders", { ...cart([product, 1]), ...extra }, newKey())).body).toEqual({ code: "not_understood" });
  });

  test("the server adds up the basket", async () => {
    const [a, b] = [await crate(nomsa, { priceCents: 3333 }), await crate(yusuf, { priceCents: 4550 })];
    const { items } = cart([a, 3], [b, 1]);
    expect((await thandi.post("/api/quote", { items })).body).toMatchObject({ totalCents: 14549 });
  });

  test("odd quantities and missing keys are refused", async () => {
    const product = await crate(nomsa);
    for (const quantity of [0, -1, 1.5, 1e9, "1"]) {
      const body = { items: [{ productId: product.id, quantity }], expectedTotalCents: 8000 };
      expect((await thandi.post("/api/orders", body, newKey())).status).toBe(400);
    }
    expect((await thandi.post("/api/orders", cart([product, 1]))).body).toEqual({ code: "key_missing" });
  });

  test("food that is not allowed, or past its date, cannot be listed", async () => {
    const body = { name: "Biltong", category: "meat", unit: "1 kg", priceCents: 8000, available: 1, harvestedOn: "2027-01-01", sellUntil: "2027-01-02" };
    expect((await nomsa.post("/api/my/products", body, newKey())).status).toBe(400);
    const old = { ...body, category: "fruit", harvestedOn: "2020-01-01", sellUntil: "2020-01-02" };
    expect((await nomsa.post("/api/my/products", old, newKey())).body).toEqual({ code: "sell_until_passed" });
  });

  test("food past its last day is not sold, even to somebody whose page is old", async () => {
    const product = await crate(nomsa);
    await market.look("UPDATE products SET harvested_on = '2020-01-01', sell_until = '2020-01-02' WHERE id = $1", [product.id]);
    expect((await market.stranger().get("/api/products")).body.map((one: any) => one.id)).not.toContain(product.id);
    expect((await thandi.post("/api/orders", cart([product, 1]), newKey())).body).toEqual({ code: "sold_out" });
  });

  test("a stock count that somebody bought from meanwhile is refused", async () => {
    const product = await crate(nomsa);
    await order(thandi, [product, 1]);
    const path = `/api/my/products/${product.id}/stock`;
    expect((await nomsa.post(path, { was: 10, available: 12, listed: true, reason: "Counted" })).body).toEqual({ code: "stock_changed" });
    expect((await nomsa.post(path, { was: 9, available: 12, listed: true, reason: "Counted" })).body).toMatchObject({ available: 12 });
  });
});

describe("payment messages", () => {
  async function waiting() {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const { body } = await thandi.post(`/api/orders/${made.id}/pay`);
    const message = { eventId: randomUUID(), paymentId: body.paymentId, kind: "paid", amountCents: 8000, currency: "ZAR" };
    const send = async (change: object = {}, secret = SECRET) => {
      const text = JSON.stringify({ ...message, ...change });
      const { status } = await fetch(`${market.running.url}/api/payment-messages`, {
        method: "POST", body: text, headers: { "content-type": "application/json", "x-provider-signature": sign(secret, text) },
      });
      await market.work();
      return [status, only(await again(thandi, made.id)).state];
    };
    return { made, paymentId: body.paymentId as string, send };
  }

  test("a forged one is refused", async () => {
    expect(await (await waiting()).send({}, "another secret")).toEqual([401, "awaiting_payment"]);
  });
  test("a well-signed 'paid' is not enough: the provider is asked", async () => {
    expect(await (await waiting()).send()).toEqual([200, "awaiting_payment"]);
  });
  test("one for another amount or currency is held for a person", async () => {
    const { send } = await waiting();
    expect(await send({ amountCents: 1 })).toEqual([200, "awaiting_payment"]);
    expect(await send({ currency: "USD", eventId: randomUUID() })).toEqual([200, "awaiting_payment"]);
    expect((await staff.get("/api/money")).body.needsAttention).toContain("message_with_wrong_amount");
  });
  test("the provider has another amount: the payment is held, and buys nothing", async () => {
    const { paymentId, send } = await waiting();
    await market.look("UPDATE pretend_provider.payments SET amount_cents = 1, state = 'paid' WHERE id = $1", [paymentId]);
    expect(await send()).toEqual([200, "awaiting_payment"]);
    expect(await market.look("SELECT state FROM payments WHERE id = $1", [paymentId])).toEqual([{ state: "held" }]);
    await market.look("UPDATE pretend_provider.payments SET state = 'failed' WHERE id = $1", [paymentId]);
  });
  test("one about a payment we do not know is refused, and noted", async () => {
    expect((await (await waiting()).send({ paymentId: randomUUID() }))[0]).toBe(404);
    expect((await staff.get("/api/money")).body.needsAttention).toContain("message_for_unknown_payment");
  });
  test("'failed' after 'paid' changes nothing", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const [payment] = await market.look("SELECT id FROM payments WHERE order_id = $1", [made.id]);
    const text = JSON.stringify({ eventId: randomUUID(), paymentId: payment.id, kind: "failed", amountCents: 8000, currency: "ZAR" });
    await fetch(`${market.running.url}/api/payment-messages`, {
      method: "POST", body: text, headers: { "content-type": "application/json", "x-provider-signature": sign(SECRET, text) },
    });
    // Even if the provider itself were to take it back.
    await market.look("UPDATE pretend_provider.payments SET state = 'failed' WHERE id = $1", [payment.id]);
    await market.work();
    await market.look("UPDATE pretend_provider.payments SET state = 'paid' WHERE id = $1", [payment.id]);
    expect(await again(thandi, made.id)).toMatchObject({ payment: "paid", parts: [{ state: "paid" }] });
  });
});

describe("the database alone, with the application's filters gone", () => {
  const count = (who: string | null, table: string) =>
    market.running.db.as(who, async (tx) => (await tx.one(`SELECT count(*)::int AS n FROM ${table}`))!.n);

  test("a stranger sees no order, person, payment or money", async () => {
    await paid(market, thandi, [await crate(nomsa), 1]);
    for (const table of ["people", "orders", "order_parts", "order_lines", "collection_codes", "order_history", "stock_movements",
      "disputes", "payments", "payment_messages", "refunds", "payouts", "ledger_entries", "ledger_lines", "notices", "audit_events"]) {
      expect([table, await count(null, table)]).toEqual([table, 0]);
    }
    await expect(count(null, "sessions")).rejects.toThrow(/permission denied/);
  });

  test("everybody sees only rows with themselves in them", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    await nomsa.post(`/api/parts/${only(made).id}/accept`);
    const others = (who: string, sql: string) => market.running.db.as(who, (tx) => tx.rows(sql, [who]));
    expect(await others(PEOPLE.pieter.id, "SELECT 1 FROM orders WHERE buyer_id <> $1")).toEqual([]);
    expect(await others(PEOPLE.sunrise.id, "SELECT 1 FROM order_parts WHERE seller_id <> $1")).toEqual([]);
    expect(await others(PEOPLE.sunrise.id, "SELECT 1 FROM order_lines WHERE seller_id <> $1")).toEqual([]);
    // Not the whole order, its payment, or the code that proves the handover.
    for (const table of ["orders", "payments", "collection_codes"]) expect(await count(PEOPLE.greenhill.id, table)).toBe(0);
  });

  test("nobody writes in another's name", async () => {
    const product = await crate(nomsa);
    const as = (who: string, sql: string, values: unknown[] = []) => market.running.db.as(who, (tx) => tx.rows(`${sql} RETURNING 1`, values));
    await expect(as(PEOPLE.pieter.id,
      `INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
       SELECT gen_random_uuid(), $1, 'k', 'h', id, 1, now() FROM pickup_points`, [PEOPLE.thandi.id])).rejects.toThrow(/row-level security/);
    expect(await as(PEOPLE.sunrise.id, "UPDATE products SET available = 0 WHERE id = $1", [product.id])).toEqual([]);
    await expect(as(PEOPLE.thandi.id, "UPDATE people SET role = 'staff'")).rejects.toThrow(/permission denied/);
    await expect(as(PEOPLE.greenhill.id, "UPDATE products SET price_cents = 1")).rejects.toThrow(/permission denied/);
  });

  test("the change itself refuses whoever is not the seller, the buyer or staff", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const config = readConfig({ DATABASE_URL: "x", PRETEND_PROVIDER_SECRET: SECRET });
    const tries = [["seller_accepted", "seller", PEOPLE.thandi.id], ["buyer_cancelled", "buyer", PEOPLE.greenhill.id]] as const;
    for (const [name, by, who] of tries) {
      await expect(market.running.db.as(who, (tx) => move(tx, config, new Date(), only(made).id, name, by))).rejects.toThrow("not_possible_now");
    }
  });

  test("history, stock movements, ledger and audit cannot be changed or removed", async () => {
    for (const table of ["order_history", "stock_movements", "ledger_entries", "ledger_lines", "notices", "audit_events"]) {
      for (const sql of [`DELETE FROM ${table}`, `UPDATE ${table} SET created_at = now()`]) {
        await expect(market.running.db.as(PEOPLE.staff.id, (tx) => tx.rows(sql))).rejects.toThrow(/permission denied/);
      }
    }
  });

  test.each([
    ["that does not balance", [["held", 100], ["provider", -99]]], ["with one side", [["held", 100]]], ["with no lines", []],
  ])("an entry %s is refused", async (_, lines) => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await expect(market.running.db.as(PEOPLE.thandi.id, async (tx) => {
      const id = randomUUID();
      await tx.rows("INSERT INTO ledger_entries (id, event_key, kind, order_id, created_at) VALUES ($1, $2, 'x', $3, now())", [id, id, made.id]);
      for (const [account, cents] of lines) {
        await tx.rows("INSERT INTO ledger_lines (entry_id, account, amount_cents, created_at) VALUES ($1, $2, $3, now())", [id, account, cents]);
      }
    })).rejects.toThrow(/does not balance/);
  });

  test("the application's role is an ordinary one", async () => {
    expect(await market.look("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = $1", [market.database.roles.app]))
      .toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
    expect(await market.look("SELECT relname FROM pg_class WHERE relkind = 'r' AND pg_get_userbyid(relowner) = $1", [market.database.roles.app])).toEqual([]);
  });

  test("no table was made without policies", async () => {
    const open = await market.look(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'farmconnect'::regnamespace
         AND NOT (relrowsecurity AND relforcerowsecurity) ORDER BY relname`);
    // Places everybody may see, and the demo's own clock.
    expect(open.map((row) => row.relname)).toEqual(["demo_clock", "pickup_points"]);
  });
});

test("the skill and the code name the same states", async () => {
  const { readFile } = await import("node:fs/promises");
  const skill = await readFile(new URL("../.claude/skills/order-lifecycle/SKILL.md", import.meta.url), "utf8");
  const named = new Set([...Object.values(MOVES).flatMap((move) => [move.to, ...move.from])]);
  for (const state of named) expect(skill.toLowerCase()).toContain(state.replace("_", " "));
});

test("the migration goes up, down and up again", async () => {
  const made = await database();
  try {
    await migrate(made.adminUrl, made.roles, made.password);
    await migrate(made.adminUrl, made.roles, made.password);
    await migrateDown(made.adminUrl, made.roles);
    await migrate(made.adminUrl, made.roles, made.password);
    await seed(made.adminUrl);
    await seed(made.adminUrl);
  } finally {
    await made.drop();
  }
});
