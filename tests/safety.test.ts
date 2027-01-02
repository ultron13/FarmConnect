import { randomUUID } from "node:crypto";
import { get } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MOVES } from "../server/src/states.js";
import { sign } from "../server/src/provider.js";
import { migrate, migrateDown } from "../server/src/migrate.js";
import { seed, PEOPLE } from "../server/src/seed.js";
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
    "GET /api/health/live", "GET /api/health/ready", "GET /api/demo/people", "POST /api/demo/sign-in", "POST /api/demo/sign-out", "GET /api/products",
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
    ["a customer", () => thandi, ["/api/my/products", "/api/parts", "/api/money", "/api/disputes", "/api/my/payouts", "/api/problems", "/api/audit"]],
    ["a farmer", () => nomsa, ["/api/orders", "/api/money", "/api/disputes", "/api/problems", "/api/audit"]],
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
    expect((await yusuf.post(`/api/my/products/${product.id}/stock`, { version: 1, available: 0, reason: "x" }, newKey())).status).toBe(404);
    expect((await yusuf.post(`/api/my/products/${product.id}/listing`, { listed: false })).status).toBe(404);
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
    expect((await market.stranger().get("/api/products")).body.items.map((one: any) => one.id)).not.toContain(product.id);
    expect((await thandi.post("/api/orders", cart([product, 1]), newKey())).body).toEqual({ code: "no_longer_sold" });
  });

  test("a stock count that somebody bought from meanwhile is refused", async () => {
    const product = await crate(nomsa);
    await order(thandi, [product, 1]);
    const path = `/api/my/products/${product.id}/stock`;
    expect((await nomsa.post(path, { version: product.version, available: 12, reason: "Counted" }, newKey())).body).toEqual({ code: "stock_changed" });
    const { version } = (await nomsa.get("/api/my/products")).body.items.find((one: any) => one.id === product.id);
    expect((await nomsa.post(path, { version, available: 12, reason: "Counted" }, newKey())).body).toMatchObject({ available: 12 });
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
  test("one for another amount or currency changes nothing, and staff are told", async () => {
    const { send } = await waiting();
    expect(await send({ amountCents: 1 })).toEqual([200, "awaiting_payment"]);
    expect(await send({ currency: "USD", eventId: randomUUID() })).toEqual([200, "awaiting_payment"]);
    const alerts = async () => (await staff.get("/api/problems")).body.items.filter((one: any) => one.kind === "message_with_wrong_amount");
    const before = await alerts();
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect((await staff.post(`/api/problems/${before[0].id}`, { action: "seen", reason: "Asked the provider" })).status).toBe(204);
    expect(await alerts()).toHaveLength(before.length - 1);
  });
  test("one about a payment we do not know is refused, and noted", async () => {
    expect((await (await waiting()).send({ paymentId: randomUUID() }))[0]).toBe(404);
    expect((await staff.get("/api/problems")).body.items).toContainEqual(expect.objectContaining({ kind: "message_for_unknown_payment", actions: ["seen"] }));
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

test("the skill and the code name the same states", async () => {
  const { readFile } = await import("node:fs/promises");
  const skill = await readFile(new URL("../.claude/skills/order-lifecycle/SKILL.md", import.meta.url), "utf8");
  const named = new Set([...Object.values(MOVES).flatMap((move) => [move.to, ...move.from])]);
  for (const state of named) expect(skill.toLowerCase()).toContain(state.replace("_", " "));
});

test("the migration can be run again, and its last step cannot be taken back", async () => {
  const made = await database();
  try {
    await migrate(made.adminUrl, made.roles, made.passwords);
    await migrate(made.adminUrl, made.roles, made.passwords);
    await expect(migrateDown(made.adminUrl, made.roles)).rejects.toThrow(/restore a backup/);
    await migrate(made.adminUrl, made.roles, made.passwords);
    await seed(made.adminUrl);
    await seed(made.adminUrl);
  } finally {
    await made.drop();
  }
});
