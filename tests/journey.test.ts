import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { again, cart, crate, Market, newKey, only, order, paid, pay, unclosed, type Caller } from "./helpers.js";

let market: Market;
let thandi: Caller, pieter: Caller, nomsa: Caller, yusuf: Caller, staff: Caller;

beforeAll(async () => {
  market = await Market.open();
  [thandi, pieter, nomsa, yusuf, staff] = await Promise.all(
    (["thandi", "pieter", "greenhill", "sunrise", "staff"] as const).map((who) => market.signIn(who))) as
    [Caller, Caller, Caller, Caller, Caller];
});
afterAll(() => market?.close());
// After every test, whatever it did: money and stock add up.
afterEach(() => market.mustAddUp());

const stockOf = async (id: string) => (await market.look("SELECT available, listed FROM products WHERE id = $1", [id]))[0];
const ledgerOf = async (orderId: string) => (await market.look(
  `SELECT e.kind, l.account, l.amount_cents::int AS cents FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
   WHERE e.order_id = $1 ORDER BY l.id`, [orderId])).map((row) => `${row.kind} ${row.account} ${row.cents}`);
const keysOf = async (who: Caller) => (await who.get("/api/notices")).body.items.map((notice: any) => notice.key);

/** Up to the moment the crate waits at the pickup point. */
async function readyOrder(quantity = 1) {
  const product = await crate(nomsa);
  const made = await paid(market, thandi, [product, quantity]);
  const part = only(made);
  expect((await nomsa.post(`/api/parts/${part.id}/accept`)).status).toBe(204);
  expect((await nomsa.post(`/api/parts/${part.id}/ready`)).status).toBe(204);
  return { product, made, part, code: only(await again(thandi, made.id)).code! };
}

describe("the whole journey", () => {
  test("list, order, pay, accept, collect with a code, and the money adds up", async () => {
    const product = await crate(nomsa, { priceCents: 8000, available: 3 });
    expect((await market.stranger().get("/api/products")).body.items).toContainEqual(product);

    const made = await order(thandi, [product, 2]);
    expect(made).toMatchObject({ totalCents: 16000, payment: "none" });
    expect(await stockOf(product.id)).toMatchObject({ available: 1 });
    // Not the farmer's business until it is paid.
    expect((await nomsa.get("/api/parts")).body.items.map((part: any) => part.id)).not.toContain(only(made).id);

    await pay(thandi, made.id);
    await market.work();
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "paid", actions: ["cancel"] });
    const id = only(made).id;
    await nomsa.post(`/api/parts/${id}/accept`);
    const { code } = only(await again(thandi, made.id));
    expect(code).toMatch(/^\d{6}$/);
    const seen = (await nomsa.get("/api/parts")).body.items.find((part: any) => part.id === id);
    expect(seen).toMatchObject({ state: "accepted", commissionCents: 1600, number: made.number });
    expect(seen.code).toBeUndefined();

    await nomsa.post(`/api/parts/${id}/ready`);
    expect((await nomsa.post(`/api/parts/${id}/collect`, { code })).status).toBe(204);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "fulfilled", handedOver: true });
    await market.skip(24);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "completed", deadlineAt: null, actions: [] });

    // By hand: R160.00 paid. Fee 3% + R1 = R5.80. Commission 10% = R16.00. Farmer R144.00.
    expect(await ledgerOf(made.id)).toEqual([
      "paid provider 15420", "paid provider_fee 580", "paid held -16000",
      "settled held 16000", "settled seller_owed -14400", "settled commission -1600",
      "payout_sent seller_owed 14400", "payout_sent provider -14400",
    ]);
    expect((await nomsa.get("/api/my/payouts")).body.items[0]).toMatchObject({ amountCents: 14400, state: "sent", orderNumber: made.number });
    expect(await keysOf(thandi)).toEqual(expect.arrayContaining(["seller_accepted.buyer", "seller_ready.buyer"]));
  });

  test("two farmers in one order live their own lives", async () => {
    const tomatoes = await crate(nomsa, { priceCents: 3333 });
    const eggs = await crate(yusuf, { name: "Eggs", priceCents: 4550 });
    const made = await paid(market, thandi, [tomatoes, 1], [eggs, 2]);
    expect(made.parts).toHaveLength(2);
    const [ours, theirs] = ["Groenkop Farm", "Sonop Eggs"].map((farm) => made.parts.find((part) => part.farmName === farm)!);

    await nomsa.post(`/api/parts/${ours!.id}/cancel`);
    await yusuf.post(`/api/parts/${theirs!.id}/accept`);
    await market.work();
    const now = await again(thandi, made.id);
    expect(now.parts.find((part) => part.id === ours!.id)).toMatchObject({ state: "cancelled", refund: "sent", totalCents: 3333 });
    expect(now.parts.find((part) => part.id === theirs!.id)).toMatchObject({ state: "accepted", refund: null, totalCents: 9100 });
    // The farmer could not deliver, so the listing waits until they have looked.
    expect(await stockOf(tomatoes.id)).toMatchObject({ available: 10, listed: false });
  });
});

describe("paying", () => {
  test("nobody pays in time: it expires, and the stock is back", async () => {
    const product = await crate(nomsa, { available: 1 });
    const made = await order(thandi, [product, 1]);
    await market.skip(1);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "expired", refund: null });
    expect(await stockOf(product.id)).toMatchObject({ available: 1 });
    expect((await thandi.post(`/api/orders/${made.id}/pay`)).body).toEqual({ code: "not_payable" });
  });

  test("the payment comes after the order expired: it goes back whole", async () => {
    const product = await crate(nomsa);
    const made = await order(thandi, [product, 1]);
    const { body } = await thandi.post(`/api/orders/${made.id}/pay`);
    await unclosed(market, async () => {
      await market.skip(1);
      await thandi.post(`/api/pretend-provider/payments/${body.paymentId}`, { how: "pay" });
      await market.work();
    });
    expect(await again(thandi, made.id)).toMatchObject({ extraRefund: "sent", parts: [{ state: "expired", refund: null }] });
    expect(await ledgerOf(made.id)).toEqual([
      "paid provider 7660", "paid provider_fee 340", "paid held -8000",
      "refund_requested held 8000", "refund_requested refund_owed -8000", "refund_sent refund_owed 8000", "refund_sent provider -8000",
    ]);
  });

  test("the same message twice pays once", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await pay(thandi, made.id, "pay_twice_told");
    await Promise.all([market.work(), market.work()]);
    expect(only(await again(thandi, made.id)).state).toBe("paid");
    expect((await ledgerOf(made.id)).filter((line) => line.startsWith("paid held"))).toHaveLength(1);
  });

  test("the message comes again after it was paid: it is finished, and nothing is left to do", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const [{ id }] = await market.look("SELECT id FROM payments WHERE order_id = $1", [made.id]);
    await market.running.payments.askAbout("00000000-0000-4000-8000-000000000001", id);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "paid", refund: null });
    expect((await again(thandi, made.id)).extraRefund).toBeNull();
  });

  test("no message comes: we ask by ourselves", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await pay(thandi, made.id, "pay_not_told");
    await market.work();
    expect(only(await again(thandi, made.id)).state).toBe("awaiting_payment");
    await market.look("UPDATE payments SET asked_at = asked_at - interval '2 minutes' WHERE order_id = $1", [made.id]);
    await market.work();
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });

  test("declined, and then paid with another try", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const first = await pay(thandi, made.id, "decline");
    await market.work();
    expect(await again(thandi, made.id)).toMatchObject({ payment: "failed", parts: [{ state: "awaiting_payment" }] });
    expect(await pay(thandi, made.id)).not.toBe(first);
    await market.work();
    expect(await again(thandi, made.id)).toMatchObject({ payment: "paid", parts: [{ state: "paid" }] });
  });

  test("pressing Pay twice at once makes one payment", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const answers = await Promise.all([1, 2, 3].map(() => thandi.post(`/api/orders/${made.id}/pay`)));
    expect(new Set(answers.map(({ body }) => body.paymentId)).size).toBe(1);
  });

  test("a payment that succeeds is refunded if the buyer cancelled meanwhile", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const { body } = await thandi.post(`/api/orders/${made.id}/pay`);
    await unclosed(market, async () => {
      await thandi.post(`/api/parts/${only(made).id}/cancel`);
      await thandi.post(`/api/pretend-provider/payments/${body.paymentId}`, { how: "pay" });
      await market.work();
    });
    expect(await again(thandi, made.id)).toMatchObject({ extraRefund: "sent", parts: [{ state: "cancelled" }] });
  });
});

describe("two at once", () => {
  test("the last crate is sold once, and the other buyer has no order to pay", async () => {
    const product = await crate(nomsa, { available: 1 });
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      (i % 2 ? thandi : pieter).post("/api/orders", cart([product, 1]), newKey())));
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(answers.filter(({ body }) => body.code === "sold_out")).toHaveLength(9);
    expect(await stockOf(product.id)).toMatchObject({ available: 0 });
    expect(await market.look("SELECT 1 FROM order_lines WHERE product_id = $1", [product.id])).toHaveLength(1);
  });

  test("two baskets with the same crates in another order do not block each other", async () => {
    const [a, b] = [await crate(nomsa, { available: 50 }), await crate(yusuf, { available: 50 })];
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      (i % 2 ? thandi : pieter).post("/api/orders", i % 2 ? cart([a, 1], [b, 1]) : cart([b, 1], [a, 1]), newKey())));
    expect(answers.map(({ status }) => status)).toEqual(Array(20).fill(201));
  });

  test("the same checkout sent again is the same order", async () => {
    const product = await crate(nomsa, { available: 5 });
    const key = newKey();
    const answers = await Promise.all([1, 2, 3].map(() => thandi.post("/api/orders", cart([product, 2]), key)));
    expect(new Set(answers.map(({ body }) => body.id)).size).toBe(1);
    expect(await stockOf(product.id)).toMatchObject({ available: 3 });
    expect((await thandi.post("/api/orders", cart([product, 1]), key)).body).toEqual({ code: "key_used_before" });
  });

  test("cancel against accept: exactly one wins", async () => {
    for (let i = 0; i < 5; i++) {
      const made = await paid(market, thandi, [await crate(nomsa), 1]);
      const path = `/api/parts/${only(made).id}`;
      const answers = await Promise.all([thandi.post(`${path}/cancel`), nomsa.post(`${path}/accept`)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
    }
  });

  test("doing it again is not an error, and does nothing", async () => {
    const product = await crate(nomsa, { available: 4 });
    const made = await paid(market, thandi, [product, 1]);
    const path = `/api/parts/${only(made).id}/cancel`;
    const answers = await Promise.all([1, 2, 3].map(() => thandi.post(path)));
    expect(answers.map(({ status }) => status)).toEqual([204, 204, 204]);
    await market.work();
    expect(await stockOf(product.id)).toMatchObject({ available: 4 });
    expect(await market.look("SELECT 1 FROM refunds WHERE order_id = $1", [made.id])).toHaveLength(1);
  });
});

describe("nobody does anything", () => {
  test("the farmer does not accept: refunded", async () => {
    const product = await crate(nomsa);
    const made = await paid(market, thandi, [product, 1]);
    await market.skip(12);
    expect(only(await again(thandi, made.id)).state).toBe("paid");
    expect(await keysOf(nomsa)).toContain("reminder_paid.seller");
    await market.skip(12);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "cancelled", refund: "sent" });
    expect(await stockOf(product.id)).toMatchObject({ available: 10 });
  });

  test("the farmer accepts and is late: the buyer may cancel, and it ends by itself", async () => {
    const [first, second] = [await paid(market, thandi, [await crate(nomsa), 1]), await paid(market, thandi, [await crate(nomsa), 1])];
    for (const made of [first, second]) await nomsa.post(`/api/parts/${only(made).id}/accept`);
    expect(only(await again(thandi, first.id)).actions).toEqual([]);
    expect((await thandi.post(`/api/parts/${only(first).id}/cancel`)).body).toEqual({ code: "not_possible_now" });
    await market.skip(24);
    expect(only(await again(thandi, first.id)).actions).toEqual(["cancel"]);
    expect((await thandi.post(`/api/parts/${only(first).id}/cancel`)).status).toBe(204);
    await market.skip(24);
    for (const made of [first, second]) {
      expect(only(await again(thandi, made.id))).toMatchObject({ state: "cancelled", refund: "sent" });
    }
  });

  test("the buyer does not collect: reminder, 24 hours, and the farmer is paid", async () => {
    const { made } = await readyOrder();
    await market.skip(24);
    expect(only(await again(thandi, made.id)).state).toBe("ready");
    expect(await keysOf(thandi)).toContain("reminder_ready.buyer");
    await market.skip(23);
    expect(only(await again(thandi, made.id)).state).toBe("ready");
    await market.skip(1);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "completed", handedOver: false, refund: null });
    expect(await ledgerOf(made.id)).toContain("payout_sent seller_owed 7200");
  });

  test("the jobs were off for days: the buyer still gets the reminder and the 24 hours", async () => {
    const { made } = await readyOrder();
    await market.skip(100);
    expect(only(await again(thandi, made.id)).state).toBe("ready");
    await market.skip(24);
    expect(only(await again(thandi, made.id)).state).toBe("completed");
  });

  test.each([[false, "cancelled", "sent"], [true, "completed", null]])(
    "nobody settles the dispute (handed over: %s): %s", async (handedOver, state, refund) => {
      const { made, part, code } = await readyOrder();
      if (handedOver) await nomsa.post(`/api/parts/${part.id}/collect`, { code });
      expect((await thandi.post(`/api/parts/${part.id}/report`, { reason: "Nobody was there" })).status).toBe(204);
      await market.skip(7 * 24 - 1);
      expect(only(await again(thandi, made.id)).state).toBe("disputed");
      await market.skip(1);
      expect(only(await again(thandi, made.id))).toMatchObject({ state, refund, dispute: { outcome: handedOver ? "pay_seller" : "refund_buyer" } });
    });

  test("every order there is comes to an end", async () => {
    const product = await crate(nomsa);
    await order(thandi, [product, 1]);
    await paid(market, thandi, [product, 1]);
    for (let i = 0; i < 6; i++) await market.skip(7 * 24);
    expect(await market.look("SELECT state FROM order_parts WHERE deadline_at IS NOT NULL")).toEqual([]);
    expect(await market.look("SELECT account FROM ledger_lines WHERE account IN ('held', 'refund_owed', 'seller_owed') GROUP BY account HAVING sum(amount_cents) <> 0")).toEqual([]);
  });
});

describe("collecting and disputes", () => {
  test("a wrong code is refused, five of them wait, and the right one works once", async () => {
    const { made, part, code } = await readyOrder();
    const wrong = code === "000000" ? "000001" : "000000";
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push((await nomsa.post(`/api/parts/${part.id}/collect`, { code: wrong })).body.code);
    expect(answers).toEqual(["code_wrong", "code_wrong", "code_wrong", "code_wrong", "code_locked", "code_locked"]);
    expect((await nomsa.post(`/api/parts/${part.id}/collect`, { code })).body).toEqual({ code: "code_locked" });
    await market.skip(1);
    expect((await nomsa.post(`/api/parts/${part.id}/collect`, { code })).status).toBe(204);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "fulfilled" });
    expect(only(await again(thandi, made.id)).code).toBeUndefined();
  });

  test.each([["refund_buyer", "cancelled"], ["pay_seller", "completed"]])("staff decide: %s", async (outcome, state) => {
    const { made, part, code, product } = await readyOrder();
    await nomsa.post(`/api/parts/${part.id}/collect`, { code });
    await thandi.post(`/api/parts/${part.id}/report`, { reason: "Half of it was rotten" });
    expect((await staff.get("/api/disputes")).body.items.find((one: any) => one.id === part.id)).toMatchObject({ actions: ["decide"] });
    const decision = { outcome, reason: "The photos show it" };
    expect((await staff.post(`/api/disputes/${part.id}/decide`, decision)).status).toBe(204);
    expect((await staff.post(`/api/disputes/${part.id}/decide`, decision)).status).toBe(204);
    await market.work();
    expect(only(await again(thandi, made.id))).toMatchObject({ state, dispute: { outcome, decisionReason: "The photos show it" } });
    // Eaten or spoiled, but not for sale again.
    expect(await stockOf(product.id)).toMatchObject({ available: 9 });
  });
});

test("food that was kept ready until somebody complained is not sold again", async () => {
  const { made, part, product } = await readyOrder();
  await thandi.post(`/api/parts/${part.id}/report`, { reason: "Nobody was there" });
  expect((await staff.post(`/api/disputes/${part.id}/decide`, { outcome: "refund_buyer", reason: "The farmer agrees" })).status).toBe(204);
  expect(only(await again(thandi, made.id)).state).toBe("cancelled");
  expect(await stockOf(product.id)).toMatchObject({ available: 9 });
});

describe("the provider does not answer", () => {
  test("a refund is tried again and again, staff can see it and hurry it, and it is sent once", async () => {
    const [first, second] = [await paid(market, thandi, [await crate(nomsa), 1]), await paid(market, thandi, [await crate(nomsa), 1])];
    const late = async () => (await staff.get("/api/problems")).body.items.filter((one: any) => one.kind === "refund_late");
    market.running.provider.down = true;
    try {
      await thandi.post(`/api/parts/${only(first).id}/cancel`);
      await market.work();
      expect(only(await again(thandi, first.id)).refund).toBe("requested");
      market.running.provider.down = false;
      await market.skip(1);
      expect(only(await again(thandi, first.id)).refund).toBe("sent");

      await thandi.post(`/api/parts/${only(second).id}/cancel`);
      market.running.provider.down = true;
      await market.work();
      for (const hours of [1, 2, 4]) await market.skip(hours);
      expect(only(await again(thandi, second.id)).refund).toBe("requested");
      await market.skip(8);
      expect(only(await again(thandi, second.id)).refund).toBe("late");
    } finally {
      market.running.provider.down = false;
    }
    const [problem] = await late();
    expect(problem).toMatchObject({ orderNumber: second.number, cents: 8000, actions: ["try_again"] });
    expect((await staff.post(`/api/problems/${problem.id}`, { action: "try_again", reason: "They are back" })).status).toBe(204);
    await market.work();
    expect(only(await again(thandi, second.id)).refund).toBe("sent");
    expect(await late()).toEqual([]);
  });

  test("nobody hurries it: a late refund is still sent by itself", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    market.running.provider.down = true;
    try {
      await thandi.post(`/api/parts/${only(made).id}/cancel`);
      for (let i = 0; i < 9; i++) await market.skip(24);
    } finally {
      market.running.provider.down = false;
    }
    await market.skip(24);
    expect(only(await again(thandi, made.id)).refund).toBe("sent");
  });

  test("a refund or payout that went through, but whose answer was lost, is not sent twice", async () => {
    const { provider } = market.running;
    const [refunded, finished] = [await paid(market, thandi, [await crate(nomsa), 1]), await readyOrder()];
    const real = { refund: provider.refund, payOut: provider.payOut };
    provider.refund = async (key, cents) => { await real.refund.call(provider, key, cents); throw new Error("answer lost"); };
    provider.payOut = async (key, cents) => { await real.payOut.call(provider, key, cents); throw new Error("answer lost"); };
    try {
      await thandi.post(`/api/parts/${only(refunded).id}/cancel`);
      await nomsa.post(`/api/parts/${finished.part.id}/collect`, { code: finished.code });
      await market.skip(24);
      expect(only(await again(thandi, refunded.id)).refund).toBe("requested");
    } finally {
      Object.assign(provider, real);
    }
    await market.skip(1);
    expect(only(await again(thandi, refunded.id)).refund).toBe("sent");
    // `mustAddUp` then finds a second transfer, if there was one.
  });

  test("a message that was saved and then interrupted is finished later", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await pay(thandi, made.id);
    market.running.provider.down = true;
    await market.work();
    market.running.provider.down = false;
    expect(only(await again(thandi, made.id)).state).toBe("awaiting_payment");
    await market.skip(0.05);
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });

  test("starting to pay says so, and a second press goes on with the same payment", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    market.running.provider.down = true;
    expect(await thandi.post(`/api/orders/${made.id}/pay`)).toMatchObject({ status: 503, body: { code: "provider_unreachable" } });
    market.running.provider.down = false;
    await pay(thandi, made.id);
    await market.work();
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });
});
