import { randomUUID } from "node:crypto";
import { get } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { OrderView, PartView } from "../shared/api.js";
import { PEOPLE } from "../server/src/seed.js";
import { again, cart, crate, Market, newKey, only, order, paid, pay, unclosed, Caller } from "./helpers.js";

// What the second audit found, on 2 January 2027. Each test that is about money
// has a market of its own, because one difference may concern everybody.
let market: Market;
let thandi: Caller, pieter: Caller, nomsa: Caller, yusuf: Caller, staff: Caller;

const open = async (env: Record<string, string> = {}) => {
  market = await Market.open(env);
  [thandi, pieter, nomsa, yusuf, staff] = await Promise.all(
    (["thandi", "pieter", "greenhill", "sunrise", "staff"] as const).map((who) => market.signIn(who))) as
    [Caller, Caller, Caller, Caller, Caller];
};
const todo = async () => (await staff.get("/api/problems")).body.items as { kind: string; id: string; cents: number; actions: string[] }[];
const act = (id: string, action: string) => staff.post(`/api/problems/${encodeURIComponent(id)}`, { action, reason: "Looked into it" });
const bank = async (id: string, how: string) => {
  expect((await thandi.post(`/api/pretend-provider/payments/${id}`, { how })).status).toBe(200);
  await market.work();
};
const paymentOf = async (made: OrderView) => (await market.look("SELECT id FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1", [made.id]))[0].id as string;
const differences = async () => (await staff.post("/api/money/check")).body.lastCheck.differences;
const ledger = async (kind: string) => market.look("SELECT created_at FROM ledger_entries WHERE kind = $1 ORDER BY line", [kind]);
const silently = async (work: () => Promise<unknown>) => {
  const { provider } = market.running, url = provider.messagesUrl;
  provider.messagesUrl = "http://127.0.0.1:9/";
  try { await work(); } finally { provider.messagesUrl = url; }
};
const finished = async (buyer: Caller, farmer: Caller): Promise<OrderView> => {
  const made = await paid(market, buyer, [await crate(farmer), 1]), path = `/api/parts/${only(made).id}`;
  await farmer.post(`${path}/accept`);
  await farmer.post(`${path}/ready`);
  expect((await farmer.post(`${path}/collect`, { code: only(await again(buyer, made.id)).code })).status).toBe(204);
  return made;
};
const payoutOf = async (farmer: Caller, made: OrderView) =>
  (await farmer.get("/api/my/payouts")).body.items.find((one: any) => one.orderNumber === made.number)?.state;
/** Another farmer, who has nothing to do with what went wrong. */
const otherFarmerIsPaid = async () => {
  const made = await finished(pieter, yusuf);
  await market.skip(24);
  return payoutOf(yusuf, made);
};

describe("a difference with the payment company ends (FC-058)", () => {
  beforeEach(() => open());
  afterEach(async () => { await market.mustAddUp(); await market.close(); });

  test.each<[string, () => Promise<unknown>]>([
    ["paid without telling, and then the bank takes it back", async () => {
      const made = await order(thandi, [await crate(nomsa), 1]);
      await bank(await pay(thandi, made.id, "pay_not_told"), "take_back");
      // It bought nothing, and the order can still be paid.
      expect(only(await again(thandi, made.id)).state).toBe("awaiting_payment");
    }],
    ["the bank takes it back twice", async () => {
      const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
      await bank(id, "take_back");
      await bank(id, "give_again");
      expect((await act(id, "restored")).status).toBe(204);
      await bank(id, "take_back");
      expect(await todo()).toMatchObject([{ kind: "payment_reversed", id }]);
      expect(await ledger("reversed")).toHaveLength(2);
      await act(id, "loss");
    }],
    ["given up, and then the bank gives it back", async () => {
      const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
      await bank(id, "take_back");
      await act(id, "loss");
      await bank(id, "give_again");
      expect(await differences()).toEqual([]);
      expect(await ledger("restored")).toHaveLength(1);
    }],
    ["the one message about it is lost", async () => {
      const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
      await silently(() => bank(id, "take_back"));
      expect(await todo()).toEqual([]);
      expect(await differences()).toEqual([]);
      expect(await todo()).toMatchObject([{ kind: "payment_reversed", id }]);
      await act(id, "loss");
    }],
    ["a payment page that stayed open for eight days", () => unclosed(market, async () => {
      const made = await order(thandi, [await crate(nomsa), 1]);
      const { body: { paymentId } } = await thandi.post(`/api/orders/${made.id}/pay`);
      await market.skip(7 * 24 + 1);
      await market.skip(24);
      expect((await again(thandi, made.id)).payment).toBe("failed");
      await thandi.post(`/api/pretend-provider/payments/${paymentId}`, { how: "pay_not_told" });
      await market.skip(24);
      expect(await again(thandi, made.id)).toMatchObject({ payment: "paid", extraRefund: "sent" });
    })],
    ["another currency, settled outside", async () => {
      const made = await order(thandi, [await crate(nomsa), 1]);
      const { body: { paymentId } } = await thandi.post(`/api/orders/${made.id}/pay`);
      await market.look("UPDATE pretend_provider.payments SET currency = 'USD', state = 'paid' WHERE id = $1", [paymentId]);
      await market.skip(0.05);
      expect((await act(paymentId, "settled_outside")).status).toBe(204);
      // Settled is settled, whatever message comes later.
      await market.running.payments.askAbout(PEOPLE.thandi.id, paymentId);
      expect(await todo()).toEqual([]);
    }],
    ["a refund went out, its answer was lost, and then the bank gave the money back too", async () => {
      const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
      const { provider } = market.running, real = provider.refund;
      provider.refund = async (key, cents) => { await real.call(provider, key, cents); throw new Error("answer lost"); };
      await thandi.post(`/api/parts/${only(made).id}/cancel`);
      await market.work();
      provider.refund = real;
      await bank(id, "take_back");
      await differences();
      expect(only(await again(thandi, made.id)).refund).toBe("sent");
      expect(await differences()).toEqual([]);
      for (const one of await todo()) expect((await act(one.id, "loss")).status).toBe(204);
    }],
  ])("%s", async (_, happens) => {
    await happens();
    expect(await otherFarmerIsPaid()).toBe("sent");
    expect(await differences()).toEqual([]);
    expect(await todo()).toEqual([]);
  });

  test("a difference in one order holds up that order, and not the others", async () => {
    const mine = await finished(thandi, nomsa);
    await market.look("UPDATE pretend_provider.payments SET fee_cents = fee_cents + 7 WHERE id = $1", [await paymentOf(mine)]);
    expect(await otherFarmerIsPaid()).toBe("sent");
    expect(await payoutOf(nomsa, mine)).toBe("requested");
    expect(await todo()).toMatchObject([{ kind: "difference", cents: -7, actions: ["explained"] }]);
    expect((await act((await todo())[0]!.id, "explained")).status).toBe(204);
    await market.work();
    expect(await payoutOf(nomsa, mine)).toBe("sent");
    expect((await staff.get("/api/money")).body.accounts).toContainEqual({ account: "difference", cents: 7 });
  });

  test("a movement of nobody holds up everybody, until staff explain it, and again if it changes", async () => {
    await market.look("INSERT INTO pretend_provider.transfers (request_key, kind, amount_cents) VALUES ('stray', 'payout', 500)");
    expect(await otherFarmerIsPaid()).toBe("requested");
    for (const who of [PEOPLE.thandi.id, PEOPLE.sunrise.id, null]) {
      expect(await market.running.db.as(who, (tx) => tx.rows("SELECT * FROM money_problems(0, now())"))).toEqual([]);
    }
    const [problem] = await todo();
    expect(problem).toMatchObject({ kind: "difference_unknown", id: "payout:stray", cents: -500 });
    for (const id of ["payout:other", "refund:stray", "stray"]) expect((await act(id, "explained")).status).toBe(409);
    for (const who of [thandi, yusuf]) expect((await who.post(`/api/problems/${problem!.id}`, { action: "explained", reason: "x" })).status).toBe(403);
    expect((await act(problem!.id, "explained")).status).toBe(204);
    expect((await act(problem!.id, "explained")).status).toBe(409);
    expect(await otherFarmerIsPaid()).toBe("sent");
    // They find their mistake, so what we wrote has to be taken back too.
    await market.look("DELETE FROM pretend_provider.transfers WHERE request_key = 'stray'");
    expect(await differences()).toEqual([{ what: "payout", id: "stray", orderId: null, ours: -500, theirs: null }]);
    expect((await act("payout:stray", "explained")).status).toBe(204);
    expect(await differences()).toEqual([]);
  });

  test("a movement made while they wrote their list is no difference (FC-063)", async () => {
    const made = await finished(thandi, nomsa);
    await market.running.clock.skip(24);
    const { provider, worker } = market.running, real = provider.movements.bind(provider);
    let first = true;
    provider.movements = async () => {
      const list = await real();
      if (first) { first = false; await new Promise((resolve) => setTimeout(resolve, 5)); await worker.work(); }
      return list;
    };
    await market.running.payments.reconcile();
    expect(await payoutOf(nomsa, made)).toBe("sent");
    const checks = await market.look("SELECT under_way, differences FROM reconciliations ORDER BY id");
    expect(checks.length).toBeGreaterThan(1);
    for (const check of checks) expect(check.differences).toEqual([]);
  });

  test("the comparison is made every day, and staff hear it when it is not (FC-065)", async () => {
    await paid(market, thandi, [await crate(nomsa), 1]);
    const count = async () => (await market.look("SELECT count(*)::int AS n FROM reconciliations"))[0].n;
    await differences();
    const before = await count();
    await market.skip(23);
    expect(await count()).toBe(before);
    await market.skip(1);
    expect(await count()).toBe(before + 1);
    const { provider } = market.running, real = provider.movements;
    provider.movements = async () => { throw new Error("no list today"); };
    await market.skip(47);
    expect(await todo()).toEqual([]);
    await market.skip(1);
    expect(await todo()).toMatchObject([{ kind: "not_compared", actions: ["compare"] }]);
    expect((await act("comparison", "compare")).status).toBe(500);
    provider.movements = real;
    expect((await act("comparison", "compare")).status).toBe(204);
    expect(await todo()).toEqual([]);
  });

  test("nothing goes out in the round in which the bank's reversal is heard (FC-059)", async () => {
    const [cancelled, done] = [await paid(market, thandi, [await crate(nomsa), 1]), await finished(pieter, nomsa)];
    await thandi.post(`/api/parts/${only(cancelled).id}/cancel`);
    await market.running.clock.skip(24);
    for (const made of [cancelled, done]) {
      await thandi.post(`/api/pretend-provider/payments/${await paymentOf(made)}`, { how: "take_back" });
    }
    await market.work();
    expect(only(await again(thandi, cancelled.id)).refund).toBe("not_needed");
    expect(await payoutOf(nomsa, done)).toBe("requested");
    expect(await market.look("SELECT 1 FROM pretend_provider.transfers")).toEqual([]);
    expect(await todo()).toMatchObject([{ kind: "payment_reversed", id: await paymentOf(done) }]);
  });

  test("and not either when nobody told us: we ask just before", async () => {
    const done = await finished(pieter, nomsa);
    await market.skip(12);
    // Compared just now, so that the payout comes before the next comparison.
    expect(await differences()).toEqual([]);
    await silently(async () => thandi.post(`/api/pretend-provider/payments/${await paymentOf(done)}`, { how: "take_back" }));
    await market.skip(12.1);
    expect(only(await again(pieter, done.id)).state).toBe("completed");
    expect(await market.look("SELECT 1 FROM pretend_provider.transfers")).toEqual([]);
    expect(await market.look("SELECT tries FROM payouts")).toEqual([{ tries: 0 }]);
    expect(await todo()).toMatchObject([{ kind: "payment_reversed" }]);
  });

  test("the day in the ledger is the day of the decision (FC-073)", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
    await bank(id, "take_back");
    await market.skip(20);
    await bank(id, "give_again");
    expect((await act(id, "restored")).status).toBe(204);
    const [[taken], [back]] = [await ledger("reversed"), await ledger("restored")];
    expect((back.created_at - taken.created_at) / 3_600_000).toBeCloseTo(20, 1);
  });

  test("R1 paid one rand short, and a payment of nothing, both end (FC-066)", async () => {
    const product = await crate(nomsa, { priceCents: 100 });
    const made = await order(thandi, [product, 1]);
    await bank(await pay(thandi, made.id, "pay_less"), "pay_less");
    expect((await again(thandi, made.id)).payment).toBe("held");
    await market.skip(49);
    expect((await again(thandi, made.id)).extraRefund).toBe("sent");

    const other = await order(thandi, [product, 1]);
    const { body: { paymentId } } = await thandi.post(`/api/orders/${other.id}/pay`);
    const { provider } = market.running;
    provider.askPayment = async () => ({ state: "paid", amountCents: 0, currency: "ZAR", feeCents: 0 });
    await market.skip(0.05);
    delete (provider as { askPayment?: unknown }).askPayment;
    expect((await again(thandi, other.id)).payment).toBe("failed");
    await market.look("UPDATE pretend_provider.payments SET state = 'failed' WHERE id = $1", [paymentId]);
  });
});

describe("the bank takes back a payment before the food was handed over (FC-061)", () => {
  beforeAll(() => open());
  afterAll(() => market.close());
  afterEach(() => market.mustAddUp());
  const notices = async (who: Caller) => (await who.get("/api/notices")).body.items.map((one: any) => one.key);

  test("the farmer is told to wait, and staff may cancel: nobody is paid twice", async () => {
    const product = await crate(nomsa);
    const made = await paid(market, thandi, [product, 1]), id = await paymentOf(made), path = `/api/parts/${only(made).id}`;
    await nomsa.post(`${path}/accept`);
    await bank(id, "take_back");
    expect(await notices(nomsa)).toContain("payment_on_hold.seller");
    const seen = (await nomsa.get("/api/parts")).body.items.find((part: PartView) => part.id === only(made).id);
    expect([seen.onHold, only(await again(thandi, made.id)).onHold]).toEqual([true, true]);
    expect(await todo()).toMatchObject([{ id, actions: ["cancel_order", "restored", "loss"] }]);
    expect((await act(id, "cancel_order")).status).toBe(204);
    await market.work();
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "cancelled", refund: "not_needed", onHold: false });
    expect(await todo()).toEqual([]);
    expect(await market.look("SELECT available, listed FROM products WHERE id = $1", [product.id])).toEqual([{ available: 10, listed: true }]);
    expect([await notices(nomsa), await notices(thandi)]).toEqual([
      expect.arrayContaining(["payment_taken_back.seller"]), expect.arrayContaining(["payment_taken_back.buyer"])]);
    expect((await act(id, "cancel_order")).status).toBe(409);

    // The bank gives it to us after all. It is the buyer's, so it goes back.
    await silently(() => bank(id, "give_again"));
    await differences();
    await market.work();
    expect(only(await again(thandi, made.id)).refund).toBe("sent");
  });

  test("what was handed over stays, and the rest is cancelled", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1], [await crate(yusuf), 1]), id = await paymentOf(made);
    const [done, rest] = ["Groenkop Farm", "Sonop Eggs"].map((farm) => made.parts.find((part) => part.farmName === farm)!);
    for (const step of ["accept", "ready"]) await nomsa.post(`/api/parts/${done!.id}/${step}`);
    const { code } = (await again(thandi, made.id)).parts.find((part) => part.id === done!.id)!;
    await nomsa.post(`/api/parts/${done!.id}/collect`, { code });
    await bank(id, "take_back");
    expect((await act(id, "cancel_order")).status).toBe(204);
    expect((await again(thandi, made.id)).parts.map((part) => [part.id, part.state])).toEqual(
      expect.arrayContaining([[done!.id, "fulfilled"], [rest!.id, "cancelled"]]));
    expect(await todo()).toMatchObject([{ id, actions: ["restored", "loss"] }]);
    expect((await act(id, "loss")).status).toBe(204);
    await market.skip(24);
    expect(await payoutOf(nomsa, made)).toBe("sent");
  });

  test("the payment comes back, and the farmer goes on", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]), id = await paymentOf(made);
    await bank(id, "take_back");
    await bank(id, "give_again");
    expect((await act(id, "restored")).status).toBe(204);
    expect(await notices(nomsa)).toContain("payment_is_back.seller");
    expect(only(await again(thandi, made.id))).toMatchObject({ onHold: false, state: "paid" });
  });

  test("nobody else may, and not for an order that was paid", async () => {
    const id = await paymentOf(await paid(market, thandi, [await crate(nomsa), 1]));
    for (const who of [thandi, nomsa]) expect((await who.post(`/api/problems/${id}`, { action: "cancel_order", reason: "x" })).status).toBe(403);
    expect((await act(id, "cancel_order")).status).toBe(409);
  });
});

describe("limits for a buyer (FC-048, FC-062, FC-064)", () => {
  beforeEach(() => open({ CANCEL_LIMIT: "3", UNPAID_LIMIT: "2" }));
  afterEach(async () => { await market.mustAddUp(); await market.close(); });
  const left = async () => (await thandi.post("/api/quote", { items: cart([await crate(nomsa), 1]).items })).body.cancels.left;

  test("cancelling first and paying all the same counts, if the payment got through", async () => {
    await unclosed(market, async () => {
      for (let n = 1; n <= 3; n++) {
        const made = await order(thandi, [await crate(nomsa), 1]);
        const { body: { paymentId } } = await thandi.post(`/api/orders/${made.id}/pay`);
        await thandi.post(`/api/parts/${only(made).id}/cancel`);
        await bank(paymentId, "pay");
        expect(await left()).toBe(3 - n);
      }
    });
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    expect((await thandi.post(`/api/parts/${only(made).id}/cancel`)).body).toEqual({ code: "cancel_limit" });
  });

  test("usually it does not get through: the payment page closes with the order", async () => {
    for (const end of ["cancelled", "expired"]) {
      const made = await order(thandi, [await crate(nomsa), 1]);
      const { body: { paymentId } } = await thandi.post(`/api/orders/${made.id}/pay`);
      if (end === "cancelled") await thandi.post(`/api/parts/${only(made).id}/cancel`); else await market.skip(1);
      expect((await thandi.post(`/api/pretend-provider/payments/${paymentId}`, { how: "pay" })).body.state).toBe("failed");
      expect(await again(thandi, made.id)).toMatchObject({ payment: "failed", parts: [{ state: end }] });
    }
    expect(await left()).toBe(3);
  });

  test("a farmer who is late costs the buyer nothing", async () => {
    for (let n = 0; n < 4; n++) {
      const made = await paid(market, thandi, [await crate(nomsa), 1]), path = `/api/parts/${only(made).id}`;
      await market.skip(12);
      expect((await thandi.post(`${path}/cancel`)).status).toBe(204);
      expect((await thandi.post(`${path}/cancel`)).status).toBe(204);
    }
    expect(await left()).toBe(3);
  });

  test("a farmer who accepted late is not late at once with the food", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]), path = `/api/parts/${only(made).id}`;
    await market.skip(12);
    await nomsa.post(`${path}/accept`);
    expect(only(await again(thandi, made.id)).actions).toEqual([]);
    expect((await thandi.post(`${path}/cancel`)).status).toBe(409);
  });

  test("two unpaid orders at a time, also when they come at once", async () => {
    const product = await crate(nomsa, { available: 50 });
    const answers = await Promise.all(Array.from({ length: 6 }, () => thandi.post("/api/orders", cart([product, 1]), newKey())));
    expect(answers.map((one) => one.status).sort()).toEqual([201, 201, 409, 409, 409, 409]);
    expect(answers.find((one) => one.status === 409)!.body).toEqual({ code: "unpaid_limit" });
    expect((await pieter.post("/api/orders", cart([product, 1]), newKey())).status).toBe(201);
    await pay(thandi, answers.find((one) => one.status === 201)!.body.id);
    await market.work();
    expect((await thandi.post("/api/orders", cart([product, 1]), newKey())).status).toBe(201);
  });
});

describe("the rest", () => {
  beforeAll(() => open());
  afterAll(() => market.close());

  test("many cancel and order the same crates at once, and nobody is told to try again (FC-047)", async () => {
    const crates = await Promise.all([nomsa, yusuf, nomsa, yusuf].map((farmer) => crate(farmer, { available: 2000 })));
    const mixed = (n: number) => cart(...crates.map((_, i) => [crates[(i * (n % 2 ? 3 : 1) + n) % 4]!, 1] as [typeof crates[0], number]));
    for (let round = 0; round < 3; round++) {
      const made = await Promise.all(Array.from({ length: 12 }, () => order(thandi, ...crates.map((one) => [one, 1] as [typeof one, number]))));
      const answers = await Promise.all(made.flatMap((one, n) => [
        thandi.post(`/api/parts/${one.parts[n % 2]!.id}/cancel`), pieter.post("/api/orders", mixed(n), newKey())]));
      expect(answers.map((one) => one.status).filter((status) => status >= 400)).toEqual([]);
    }
    expect((await market.look("SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()"))[0].n).toBe(0);
  });

  test("messages and problems are never cut off without a word (FC-045)", async () => {
    const part = only(await paid(market, thandi, [await crate(nomsa), 1])).id;
    await market.look("INSERT INTO notices (person_id, part_id, notice_key, created_at) SELECT $1, $2, 'seller_ready.buyer', now() FROM generate_series(1, 130)", [PEOPLE.thandi.id, part]);
    const ids: number[] = [];
    for (let next: string | null = ""; next !== null;) {
      const { body } = await thandi.get(`/api/notices${next && `?after=${next}`}`);
      ids.push(...body.items.map((one: any) => one.id));
      next = body.next;
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(130);
    await market.look("INSERT INTO audit_events (kind, detail, created_at) SELECT 'message_for_unknown_payment', 'x', now() FROM generate_series(1, 120)");
    const { body } = await staff.get("/api/problems");
    expect([body.items.length, body.total]).toEqual([100, 120]);
  });

  test("the audit trail shows each line once, and who it was (FC-067)", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]), path = `/api/parts/${only(made).id}`;
    for (const step of ["accept", "ready"]) await nomsa.post(`${path}/${step}`);
    await thandi.post(`${path}/report`, { reason: "Rotten" });
    expect((await staff.post(`/api/disputes/${only(made).id}/decide`, { outcome: "refund_buyer", reason: "I saw the photo" })).status).toBe(204);
    const all: any[] = [];
    for (let next: string | null = ""; next !== null;) {
      const { body } = await staff.get(`/api/audit${next && `?after=${next}`}`);
      all.push(...body.items);
      next = body.next;
    }
    expect(new Set(all.map((one) => one.id)).size).toBe(all.length);
    expect(all.length).toBe((await market.look("SELECT count(*)::int AS n FROM audit_events"))[0].n);
    expect(all.find((one) => one.kind === "staff_refund_buyer")).toMatchObject({ by: PEOPLE.staff.name, detail: `${only(made).id}: I saw the photo` });
    expect(all.find((one) => one.kind === "message_for_unknown_payment").by).toBeNull();
  });

  test("rows that share a moment are all in the list", async () => {
    await Promise.all(Array.from({ length: 60 }, () => crate(yusuf)));
    await market.look("UPDATE products SET created_at = '2027-01-01T12:00:00Z' WHERE seller_id = $1", [PEOPLE.sunrise.id]);
    const first = (await yusuf.get("/api/my/products")).body, second = (await yusuf.get(`/api/my/products?after=${first.next}`)).body;
    const ids = [...first.items, ...second.items].map((one: any) => one.id);
    expect(new Set(ids).size).toBe((await market.look("SELECT count(*)::int AS n FROM products WHERE seller_id = $1", [PEOPLE.sunrise.id]))[0].n);
  });

  test("the buyer does not see the commission, and the farmer no order that was never paid", async () => {
    const unpaid = await order(thandi, [await crate(nomsa), 1]);
    await thandi.post(`/api/parts/${only(unpaid).id}/cancel`);
    const bought = only(await paid(market, thandi, [await crate(nomsa), 1]));
    expect(bought).not.toHaveProperty("commissionCents");
    const done = (await nomsa.get("/api/parts?show=done")).body.items.map((part: PartView) => part.id);
    expect(done).not.toContain(only(unpaid).id);
  });

  test("a locked code waits fifteen minutes, and not less", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]), path = `/api/parts/${only(made).id}`;
    for (const step of ["accept", "ready"]) await nomsa.post(`${path}/${step}`);
    const code = only(await again(thandi, made.id)).code!, wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) await nomsa.post(`${path}/collect`, { code: wrong });
    await market.running.clock.skip(14 / 60);
    expect((await nomsa.post(`${path}/collect`, { code })).body).toEqual({ code: "code_locked" });
    await market.running.clock.skip(1.1 / 60);
    expect((await nomsa.post(`${path}/collect`, { code })).status).toBe(204);
  });

  test("work that fails waits longer each time", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await pay(thandi, made.id);
    const { provider, clock, worker } = market.running;
    const waits: number[] = [];
    provider.askPayment = async () => { throw new Error("not now"); };
    for (let i = 0; i < 4; i++) {
      await worker.work();
      const [row] = await market.look("SELECT next_at FROM work_retries WHERE kind = 'message'");
      waits.push((row.next_at - clock.now().getTime()) / 60_000);
      await clock.skip((row.next_at - clock.now().getTime() + 1000) / 3_600_000);
    }
    delete (provider as { askPayment?: unknown }).askPayment;
    expect(waits.map(Math.round)).toEqual([1, 2, 4, 8]);
  });

  const listing = (change: object) => nomsa.post("/api/my/products", {
    name: "Tomatoes", category: "vegetables", unit: "crate", priceCents: 8000, available: 1,
    harvestedOn: market.running.clock.today(), sellUntil: market.running.clock.today(), ...change }, newKey());
  test.each(["\u3164", "\u115f", "Eggs\u2800", "a\u3164b"])("a name with something invisible is refused (FC-053): %j", async (name) => {
    expect((await listing({ name })).body).toEqual({ code: "not_understood" });
  });
  test.each([["Rawmilk", "l"], ["Cream", "l"], ["Canned peaches", "tin"], ["Tomatoes", "1 l raw milk"], ["Beef", "kg"], ["Beef tomatoes and beef", "kg"], ["Gedroogde perskes", "sak"]])(
    "needs a check first (FC-012): %s, %s", async (name, unit) => expect((await listing({ name, unit })).body).toEqual({ code: "needs_a_check" }));
  test.each(["Beef tomatoes", "Butter lettuce", "Juice oranges", "Butternut", "Mushy peas in the pod"])("is taken: %s", async (name) =>
    expect((await listing({ name })).status).toBe(201));
  test("eggs for six weeks, and not a day more", async () => {
    const until = (days: number) => new Date(Date.parse(market.running.clock.today()) + days * 86_400_000).toISOString().slice(0, 10);
    expect((await listing({ category: "hen_eggs", sellUntil: until(42) })).status).toBe(201);
    expect((await listing({ category: "hen_eggs", sellUntil: until(43) })).body).toEqual({ code: "sell_until_too_late" });
  });

  test.each(["localhost.evil.example", "127.0.0.1.evil.example", "evil-localhost", "localhost:80@evil.example"])("the name %s is turned away", async (host) => {
    const status = await new Promise((resolve, reject) => {
      get(`${market.running.url}/api/products`, { headers: { host } }, (response) => { response.resume(); resolve(response.statusCode); }).on("error", reject);
    });
    expect(status).toBe(403);
  });

  test("a session lasts twelve hours, in the browser and here", async () => {
    const answer = await fetch(`${market.running.url}/api/demo/sign-in`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ personId: PEOPLE.pieter.id }) });
    expect(answer.headers.getSetCookie()[0]).toMatch(/Max-Age=43200;/);
    const [row] = await market.look("SELECT extract(epoch FROM max(expires_at) - now())::int AS seconds FROM sessions");
    expect(Math.abs(row.seconds - 43_200)).toBeLessThan(60);
  });

  test("the database has other rules than the settings: it does not start", async () => {
    await market.look("UPDATE settings SET accept_hours = 25");
    const { start } = await import("../server/src/app.js");
    const { readConfig } = await import("../server/src/config.js");
    const { settings } = await import("./database.js");
    await expect(start(readConfig(settings(market.database, { WORK_SECONDS: "0" })))).rejects.toThrow(/accept_hours/);
    await market.look("UPDATE settings SET accept_hours = 24");
  });
});

test("strangers are counted too, and the log keeps no cookie, name or code", async () => {
  const lines: string[] = [];
  const spies = (["log", "error"] as const).map((name) => vi.spyOn(console, name).mockImplementation((line) => { lines.push(String(line)); }));
  await open({ REQUESTS_PER_MINUTE: "20", LOG_REQUESTS: "1" });
  try {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    await nomsa.post(`/api/parts/${only(made).id}/accept`);
    const { code } = only(await again(thandi, made.id));
    await nomsa.post(`/api/parts/${randomUUID()}/collect`, { code });
    const answers = [];
    for (let i = 0; i < 45; i++) answers.push((await market.stranger().get("/api/products")).status);
    expect(answers).toContain(429);
    // A flood of forged payment messages does not close any other route.
    const guesses = [];
    for (let i = 0; i < 45; i++) guesses.push((await new Caller(market.running.url, `farmconnect_demo=${randomUUID()}`).get("/api/me")).status);
    expect(new Set(guesses)).toEqual(new Set([401, 429]));
    expect((await thandi.get("/api/me")).status).toBe(200);
    const text = lines.join("\n");
    expect(text).toContain('"event":"request"');
    for (const secret of [thandi.cookie.split("=")[1]!, "Thandi", `"${code}"`, "cookie"]) expect(text).not.toContain(secret);
  } finally {
    await market.close();
    for (const spy of spies) spy.mockRestore();
  }
});
