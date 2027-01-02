import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { PartView } from "../shared/api.js";
import { Worker } from "../server/src/worker.js";
import { again, cart, crate, Market, newKey, only, order, paid, pay, unclosed, type Caller } from "./helpers.js";

// What goes wrong in real life, found by the audit of 1 January 2027. The
// numbers are in .claude/skills/release-audit/findings.md.
let market: Market;
let thandi: Caller, pieter: Caller, nomsa: Caller, yusuf: Caller, staff: Caller;

beforeAll(async () => {
  market = await Market.open();
  [thandi, pieter, nomsa, yusuf, staff] = await Promise.all(
    (["thandi", "pieter", "greenhill", "sunrise", "staff"] as const).map((who) => market.signIn(who))) as
    [Caller, Caller, Caller, Caller, Caller];
});
afterAll(() => market?.close());
afterEach(() => market.mustAddUp());

const problems = async (kind: string) => (await staff.get("/api/problems")).body.items.filter((one: any) => one.kind === kind);
const act = (id: string, action: string) => staff.post(`/api/problems/${id}`, { action, reason: "Looked into it" });
const notices = async (who: Caller) => (await who.get("/api/notices")).body.items.map((one: any) => one.key);
const down = async (work: () => Promise<unknown>) => {
  market.running.provider.down = true;
  try { await work(); } finally { market.running.provider.down = false; }
};
const readyOrder = async () => {
  const made = await paid(market, thandi, [await crate(nomsa), 1]);
  const path = `/api/parts/${only(made).id}`;
  await nomsa.post(`${path}/accept`);
  await nomsa.post(`${path}/ready`);
  return { made, path, code: only(await again(thandi, made.id)).code! };
};
const completed = async () => {
  const { made, path, code } = await readyOrder();
  await nomsa.post(`${path}/collect`, { code });
  return made;
};
const payoutOf = async (number: string) =>
  (await nomsa.get("/api/my/payouts")).body.items.find((one: any) => one.orderNumber === number)?.state;

describe("the database goes away (FC-034)", () => {
  const cut = (who = "true") => market.look(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid() AND ${who}`);

  test("connections are cut while people ask: nobody gets nonsense, and the next question is answered", async () => {
    const asking = Array.from({ length: 200 }, async (_, n) => {
      await new Promise((resolve) => setTimeout(resolve, n * 2));
      return (await thandi.get("/api/orders")).status;
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      await cut();
    }
    for (const status of await Promise.all(asking)) expect([200, 503]).toContain(status);
    expect((await thandi.get("/api/orders")).status).toBe(200);
  });

  test("health says so, and says so when the jobs have stopped", async () => {
    expect(await market.stranger().get("/api/health/ready")).toEqual({ status: 200, body: { database: true, jobs: true } });
    const worker = market.running.worker;
    worker.isWell = () => false;
    expect(await market.stranger().get("/api/health/ready")).toEqual({ status: 503, body: { database: true, jobs: false } });
    delete (worker as Partial<Worker>).isWell;
    await market.look(`ALTER ROLE ${market.database.roles.app} NOLOGIN`);
    await cut();
    expect(await market.stranger().get("/api/health/ready")).toMatchObject({ status: 503, body: { database: false } });
    expect((await market.stranger().get("/api/health/live")).status).toBe(200);
    await market.look(`ALTER ROLE ${market.database.roles.app} LOGIN`);
    expect((await market.stranger().get("/api/health/ready")).status).toBe(200);
  });

  test("jobs that were never done, or long ago, are not well; and two rounds never overlap", async () => {
    const { jobs, clock, payments } = market.running;
    const worker = new Worker(jobs, clock, { workSeconds: 0.01 } as never, payments);
    expect(worker.isWell()).toBe(false);
    worker.lastRun = new Date(Date.now() - 50_000);
    expect(worker.isWell()).toBe(true);
    worker.lastRun = new Date(Date.now() - 70_000);
    expect(worker.isWell()).toBe(false);
    let now = 0, most = 0, rounds = 0;
    worker.work = async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 40));
      now--; rounds++;
    };
    worker.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await worker.stop();
    expect([most, now]).toEqual([1, 0]);
    expect(rounds).toBeGreaterThan(1);
  });
});

describe("the provider took another amount (FC-035)", () => {
  async function held() {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const id = await pay(thandi, made.id, "pay_less");
    await market.work();
    expect((await again(thandi, made.id)).payment).toBe("held");
    return { made, id };
  }

  test("the buyer is told and cannot pay twice, and staff give it back", async () => {
    const { made, id } = await held();
    expect((await thandi.post(`/api/orders/${made.id}/pay`)).body).toEqual({ code: "payment_held" });
    expect(await problems("payment_held")).toMatchObject([{ id, orderNumber: made.number, cents: 7900, actions: ["give_back"] }]);
    // Hearing of it again changes nothing.
    await market.running.payments.askAbout((await market.look("SELECT buyer_id FROM payments WHERE id = $1", [id]))[0].buyer_id, id);
    expect((await again(thandi, made.id)).payment).toBe("held");
    // Not even when the provider changes its mind about the amount.
    await market.look("UPDATE pretend_provider.payments SET amount_cents = 8000 WHERE id = $1", [id]);
    await market.running.payments.askAbout((await market.look("SELECT buyer_id FROM payments WHERE id = $1", [id]))[0].buyer_id, id);
    expect(await again(thandi, made.id)).toMatchObject({ payment: "held", parts: [{ state: "awaiting_payment" }] });
    await market.look("UPDATE pretend_provider.payments SET amount_cents = 7900 WHERE id = $1", [id]);
    // It is in rand, so it cannot be put aside as settled elsewhere.
    expect((await act(id, "settled_outside")).body).toEqual({ code: "not_possible_now" });
    expect((await act(id, "give_back")).status).toBe(204);
    await market.work();
    expect((await again(thandi, made.id)).extraRefund).toBe("sent");
    expect((await act(id, "give_back")).body).toEqual({ code: "not_possible_now" });
    expect((await staff.get("/api/audit")).body.items[0]).toMatchObject({ kind: "staff_give_back", detail: `${id}: Looked into it` });
  });

  test("nobody does anything: after 48 hours it goes back by itself", async () => {
    const { made } = await held();
    await market.skip(47);
    expect((await again(thandi, made.id)).extraRefund).toBeNull();
    await market.skip(1);
    expect((await again(thandi, made.id)).extraRefund).toBe("sent");
  });

  test("another currency is never counted as rand, and staff settle it with the provider", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    const { body: { paymentId } } = await thandi.post(`/api/orders/${made.id}/pay`);
    await market.look("UPDATE pretend_provider.payments SET currency = 'USD', state = 'paid' WHERE id = $1", [paymentId]);
    await market.skip(0.05);
    expect(only(await again(thandi, made.id)).state).toBe("awaiting_payment");
    expect(await problems("payment_other_currency")).toMatchObject([{ id: paymentId, cents: null, actions: ["settled_outside"] }]);
    expect((await act(paymentId, "give_back")).status).toBe(409);
    expect((await act(paymentId, "settled_outside")).status).toBe(204);
    expect(await market.look("SELECT 1 FROM ledger_entries WHERE event_key LIKE '%' || $1", [paymentId])).toEqual([]);
  });

  test("only staff may do any of it", async () => {
    for (const who of [thandi, nomsa]) expect((await who.post(`/api/problems/${randomUUID()}`, { action: "give_back", reason: "x" })).status).toBe(403);
    for (const action of ["give_back", "try_again", "loss", "settled_outside"]) expect((await act(randomUUID(), action)).status).toBe(409);
    expect((await act("999999", "seen")).status).toBe(409);
  });
});

describe("paid in time (FC-036)", () => {
  const unheard = async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    return { made, id: await pay(thandi, made.id, "pay_not_told") };
  };
  test("the provider is asked once more before the order ends", async () => {
    const { made, id } = await unheard();
    // As if we had only just asked, so that the ordinary question is not due.
    await market.look("UPDATE payments SET asked_at = asked_at + interval '1 day' WHERE id = $1", [id]);
    await market.skip(0.5);
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });
  test("the provider does not answer for a while: the order waits for it", async () => {
    const { made } = await unheard();
    await down(() => market.skip(0.5));
    expect(only(await again(thandi, made.id)).state).toBe("awaiting_payment");
    await market.skip(0.1);
    expect(only(await again(thandi, made.id)).state).toBe("paid");
  });
  test("but not for ever, and then the money goes back", async () => {
    const { made } = await unheard();
    await down(async () => { for (let i = 0; i < 4; i++) await market.skip(0.3); });
    expect(only(await again(thandi, made.id)).state).toBe("expired");
    await market.skip(2);
    expect((await again(thandi, made.id)).extraRefund).toBe("sent");
  });
  test("a payment page that will not close is given up after a week", () => unclosed(market, async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await thandi.post(`/api/orders/${made.id}/pay`);
    await market.skip(24);
    expect((await again(thandi, made.id)).payment).toBe("waiting");
    await market.skip(6.1 * 24);
    expect((await again(thandi, made.id)).payment).toBe("failed");
  }));
});

describe("both sides of a dispute (FC-043)", () => {
  test("the farmer answers once, and staff and buyer can read it", async () => {
    const { made, path } = await readyOrder();
    expect((await nomsa.post(`${path}/answer`, { answer: "Too early" })).status).toBe(409);
    await thandi.post(`${path}/report`, { reason: "Nobody there" });
    expect((await thandi.post(`${path}/answer`, { answer: "I am the farmer" })).status).toBe(403);
    expect((await yusuf.post(`${path}/answer`, { answer: "So am I" })).status).toBe(404);
    const mine = async (who: Caller, list: string): Promise<PartView> =>
      (await who.get(list)).body.items.find((part: PartView) => part.id === only(made).id);
    expect((await mine(nomsa, "/api/parts")).actions).toEqual(["collect", "answer"]);
    expect((await nomsa.post(`${path}/answer`, { answer: "I waited\nuntil six" })).status).toBe(204);
    expect((await nomsa.post(`${path}/answer`, { answer: "I waited\nuntil six" })).status).toBe(204);
    expect((await nomsa.post(`${path}/answer`, { answer: "Another story" })).status).toBe(409);
    expect((await mine(nomsa, "/api/parts")).actions).toEqual(["collect"]);
    expect((await mine(staff, "/api/disputes")).dispute).toMatchObject({ reason: "Nobody there", answer: "I waited\nuntil six", urgent: false });
    expect(only(await again(thandi, made.id)).dispute!.answer).toBe("I waited\nuntil six");
    await market.skip(84);
    expect(await notices(nomsa)).toContain("reminder_disputed.seller");
    expect((await mine(staff, "/api/disputes")).dispute).toMatchObject({ urgent: true });
  });

  test("the right code after a report proves the handover, and decides if nobody else does", async () => {
    const { made, path, code } = await readyOrder();
    await thandi.post(`${path}/report`, { reason: "Changed my mind" });
    expect(only(await again(thandi, made.id)).code).toBe(code);
    expect((await nomsa.post(`${path}/collect`, { code: code === "000000" ? "000001" : "000000" })).body).toEqual({ code: "code_wrong" });
    expect((await nomsa.post(`${path}/collect`, { code })).status).toBe(204);
    expect((await nomsa.post(`${path}/collect`, { code })).status).toBe(204);
    const now = only(await again(thandi, made.id));
    expect(now).toMatchObject({ state: "disputed", handedOver: true });
    expect(now.code).toBeUndefined();
    expect(now.history.map((one) => one.reason).filter((reason) => reason === "handover_proved")).toHaveLength(1);
    await market.skip(84);
    await market.skip(84);
    expect(only(await again(thandi, made.id))).toMatchObject({ state: "completed", dispute: { outcome: "pay_seller" } });
  });
});

test("fifty payments that cannot be asked about do not hold up the next (FC-044)", async () => {
  const product = await crate(nomsa, { available: 60 });
  const bad = new Set<string>();
  for (let i = 0; i < 51; i++) {
    const made = await order(thandi, [product, 1]);
    bad.add((await thandi.post(`/api/orders/${made.id}/pay`)).body.paymentId);
  }
  const good = await order(thandi, [product, 1]);
  await pay(thandi, good.id, "pay_not_told");
  const provider = market.running.provider, ask = provider.askPayment.bind(provider);
  let asked = 0;
  provider.askPayment = (id) => { if (bad.has(id)) { asked++; return Promise.reject(new Error("not now")); } return ask(id); };
  try {
    await market.skip(0.05);
    expect(only(await again(thandi, good.id)).state).toBe("paid");
    // And each was asked about once in this round, not over and over.
    expect(asked).toBe(51);
  } finally {
    provider.askPayment = ask;
  }
  await market.skip(24);
  await market.skip(7 * 24);
});

describe("long lists (FC-045)", () => {
  const all = async (who: Caller, path: string) => {
    const ids: string[] = [];
    for (let next: string | null = ""; next !== null;) {
      const { status, body } = await who.get(path + (next && `${path.includes("?") ? "&" : "?"}after=${next}`));
      expect(status).toBe(200);
      expect(body.items.length).toBeLessThanOrEqual(50);
      ids.push(...body.items.map((one: any) => one.id));
      next = body.next;
    }
    expect(new Set(ids).size).toBe(ids.length);
    return ids;
  };

  test("with more than a page of orders the most urgent one is first, and none is missing", async () => {
    const product = await crate(nomsa, { available: 120 });
    const first = await paid(market, pieter, [product, 1]);
    await market.skip(0.01);
    const ids = [];
    for (let i = 0; i < 104; i++) {
      const made = await order(pieter, [product, 1]);
      await pay(pieter, made.id);
      ids.push(only(made).id);
    }
    await market.work();
    expect((await nomsa.get("/api/parts")).body.items.find((part: PartView) => part.state === "paid").id).toBe(only(first).id);
    expect(await all(nomsa, "/api/parts")).toEqual(expect.arrayContaining([only(first).id, ...ids]));
    expect((await all(pieter, "/api/orders")).length).toBe(105);
    expect((await nomsa.post(`/api/parts/${only(first).id}/accept`)).status).toBe(204);
    await market.skip(25);
    expect(await all(nomsa, "/api/parts?show=done")).toEqual(expect.arrayContaining(ids));
    expect(await all(nomsa, "/api/parts")).not.toContain(ids[0]);
    expect(await all(pieter, "/api/orders")).toEqual([first.id]);
  });
  test("the market and the farmer's own products too", async () => {
    const ids = [];
    for (let i = 0; i < 55; i++) ids.push((await crate(yusuf)).id);
    expect(await all(market.stranger(), "/api/products")).toEqual(expect.arrayContaining(ids));
    expect((await all(yusuf, "/api/my/products")).length).toBe(55);
  });
  test("an invented place in a list is refused", async () => {
    for (const after of ["x", "1_2", "'; DROP"]) expect((await thandi.get(`/api/orders?after=${encodeURIComponent(after)}`)).status).toBe(400);
    expect((await staff.get("/api/audit?after=x")).status).toBe(400);
  });
});

describe("the bank takes a payment back (FC-046)", () => {
  const takenBack = async (made: { id: string }) => {
    const [{ id }] = await market.look("SELECT id FROM payments WHERE order_id = $1 AND used", [made.id]);
    await thandi.post(`/api/pretend-provider/payments/${id}`, { how: "take_back" });
    await market.work();
    return id as string;
  };

  test("the farmer's money waits, staff are told, and it goes on when the bank gives it back", async () => {
    const made = await completed();
    const id = await takenBack(made);
    await market.skip(24);
    expect(only(await again(thandi, made.id)).state).toBe("completed");
    expect(await payoutOf(made.number)).toBe("requested");
    expect(await problems("payment_reversed")).toMatchObject([{ id, orderNumber: made.number, cents: 8000, actions: ["restored", "loss"] }]);
    expect((await act(id, "restored")).body).toEqual({ code: "provider_says_otherwise" });
    await thandi.post(`/api/pretend-provider/payments/${id}`, { how: "give_again" });
    expect((await act(id, "restored")).status).toBe(204);
    await market.work();
    expect(await payoutOf(made.number)).toBe("sent");
  });

  test("it is lost: the farmer who did the work is paid, and the loss is in the books", async () => {
    const made = await completed();
    const id = await takenBack(made);
    expect((await act(id, "loss")).status).toBe(204);
    await market.skip(24);
    expect(await payoutOf(made.number)).toBe("sent");
    expect((await staff.get("/api/money")).body.accounts).toContainEqual({ account: "chargeback", cents: 8000 });
  });

  test("it is lost and the order is cancelled: the buyer is not paid twice", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const id = await takenBack(made);
    await nomsa.post(`/api/parts/${only(made).id}/cancel`);
    await market.work();
    expect(only(await again(thandi, made.id)).refund).toBe("requested");
    await act(id, "loss");
    await market.work();
    expect(only(await again(thandi, made.id)).refund).toBe("not_needed");
  });
});

test("cancelling and ordering the same crates at once never fails (FC-047)", async () => {
  const [a, b] = [await crate(nomsa, { available: 500 }), await crate(yusuf, { available: 500 })];
  for (let round = 0; round < 12; round++) {
    const made = await Promise.all([1, 2, 3].map(() => order(thandi, [a, 1], [b, 1])));
    const answers = await Promise.all(made.flatMap((one) => [
      thandi.post(`/api/parts/${one.parts[0]!.id}/cancel`), pieter.post("/api/orders", cart([b, 1], [a, 1]), newKey()),
      thandi.post(`/api/parts/${one.parts[1]!.id}/cancel`),
    ]));
    expect(answers.map((answer) => answer.status).filter((status) => status >= 400)).toEqual([]);
  }
});

describe("cancelling (FC-048, 050, 051)", () => {
  test("free until the farmer accepts, and then a limit on how often", async () => {
    const strict = await Market.open({ CANCEL_LIMIT: "2" });
    try {
      const [buyer, other, farmer, second] = await Promise.all(
        (["thandi", "pieter", "greenhill", "sunrise"] as const).map((who) => strict.signIn(who))) as [Caller, Caller, Caller, Caller];
      const make = async (who = buyer) => paid(strict, who, [await crate(farmer), 1], [await crate(second), 1]);
      const cancel = (id: string, who = buyer) => who.post(`/api/parts/${id}/cancel`);

      const one = await make();
      expect(one.cancels!.left).toBe(2);
      // Two farmers in one order count once.
      for (const part of one.parts) expect((await cancel(part.id)).status).toBe(204);
      const two = await make();
      expect(two.cancels!.left).toBe(1);
      expect((await cancel(two.parts[0]!.id)).status).toBe(204);
      // The rest of an order that was already counted.
      expect((await cancel(two.parts[1]!.id)).status).toBe(204);

      const three = await make();
      expect(three).toMatchObject({ cancels: { left: 0, most: 2, days: 30 }, parts: [{ actions: [] }, { actions: [] }] });
      expect((await cancel(three.parts[0]!.id)).body).toEqual({ code: "cancel_limit" });
      expect((await make(other)).cancels!.left).toBe(2);
      // Not paid yet costs nobody anything, and is not counted.
      const unpaid = await order(buyer, [await crate(farmer), 1]);
      expect((await cancel(only(unpaid).id)).status).toBe(204);
      // A farmer who lets them wait is no reason to keep them.
      await strict.skip(12);
      expect((await cancel(three.parts[0]!.id)).status).toBe(204);
      await strict.skip(31 * 24);
      expect((await make()).cancels!.left).toBe(2);
      expect((await buyer.post("/api/quote", { items: cart([await crate(farmer), 1]).items })).body.cancels).toEqual({ left: 2, most: 2, days: 30 });
      await strict.mustAddUp();
    } finally {
      await strict.close();
    }
  });

  test("two orders cancelled at the same moment do not both use the last one", async () => {
    const strict = await Market.open({ CANCEL_LIMIT: "1" });
    try {
      const [buyer, farmer] = await Promise.all([strict.signIn("thandi"), strict.signIn("greenhill")]);
      const made = [];
      for (let i = 0; i < 4; i++) made.push(await paid(strict, buyer, [await crate(farmer), 1]));
      const answers = await Promise.all(made.map((one) => buyer.post(`/api/parts/${only(one).id}/cancel`)));
      expect(answers.map((answer) => answer.status).sort()).toEqual([204, 409, 409, 409]);
    } finally {
      await strict.close();
    }
  });

  test("an unpaid order ends for every farmer in it, and they never hear of it", async () => {
    const product = await crate(nomsa);
    const made = await order(thandi, [product, 1], [await crate(yusuf), 1]);
    expect((await thandi.post(`/api/parts/${made.parts[0]!.id}/cancel`)).status).toBe(204);
    expect((await again(thandi, made.id)).parts.map((part) => part.state)).toEqual(["cancelled", "cancelled"]);
    expect(await market.look("SELECT person_id FROM notices WHERE part_id = ANY($1)", [made.parts.map((part) => part.id)])).toEqual([]);
  });

  test("pressing Cancel twice on a late order is not an error", async () => {
    const made = await paid(market, thandi, [await crate(nomsa), 1]);
    const path = `/api/parts/${only(made).id}`;
    await nomsa.post(`${path}/accept`);
    await market.skip(24);
    expect(await notices(thandi)).toContain("reminder_accepted.buyer");
    expect(await notices(nomsa)).toContain("reminder_accepted.seller");
    for (let i = 0; i < 2; i++) expect((await thandi.post(`${path}/cancel`)).status).toBe(204);
  });
});

describe("our money against the provider's (FC-049)", () => {
  const check = async () => (await staff.post("/api/money/check")).body;

  test("a payment under way is no alarm, and everything else agrees", async () => {
    const made = await order(thandi, [await crate(nomsa), 1]);
    await pay(thandi, made.id, "pay_not_told");
    expect(await check()).toMatchObject({ ledgerBalances: true, lastCheck: { underWay: 1, differences: [] } });
    await market.skip(0.05);
    expect((await check()).lastCheck).toMatchObject({ underWay: 0, differences: [] });
  });

  test("two mistakes that hide each other in the total are both named, and no farmer is paid meanwhile", async () => {
    const made = await completed();
    const sent = (await market.look("SELECT id, order_id, amount_cents FROM payouts WHERE state = 'sent' LIMIT 1"))[0];
    await market.look("UPDATE pretend_provider.transfers SET amount_cents = amount_cents - 500 WHERE request_key = $1", [sent.id]);
    const stray = randomUUID();
    await market.look("INSERT INTO pretend_provider.transfers (request_key, kind, amount_cents) VALUES ($1, 'refund', 500)", [stray]);
    const { lastCheck } = await check();
    expect(lastCheck.differences).toHaveLength(2);
    expect(lastCheck.differences).toEqual(expect.arrayContaining([
      { what: "refund", id: stray, orderId: null, ours: null, theirs: -500 },
      { what: "payout", id: sent.id, orderId: sent.order_id, ours: -sent.amount_cents, theirs: -sent.amount_cents + 500 },
    ]));
    await market.skip(24);
    expect(await payoutOf(made.number)).toBe("requested");
    await market.look("DELETE FROM pretend_provider.transfers WHERE request_key = $1", [stray]);
    await market.look("UPDATE pretend_provider.transfers SET amount_cents = amount_cents + 500 WHERE request_key = $1", [sent.id]);
    await market.skip(1);
    expect(await payoutOf(made.number)).toBe("sent");
  });

  test("something the provider has lost is named too", async () => {
    const [row] = await market.look("DELETE FROM pretend_provider.transfers WHERE request_key = (SELECT min(request_key) FROM pretend_provider.transfers) RETURNING *");
    expect((await check()).lastCheck.differences).toEqual([{ what: row.kind, id: row.request_key, orderId: expect.any(String), ours: -row.amount_cents, theirs: null }]);
    await market.look("INSERT INTO pretend_provider.transfers VALUES ($1, $2, $3, $4)", [row.request_key, row.kind, row.amount_cents, row.created_at]);
    expect((await check()).lastCheck.differences).toEqual([]);
  });

  test("a ledger that does not balance is seen", async () => {
    await market.look("ALTER TABLE ledger_lines DISABLE TRIGGER USER");
    const [line] = await market.look("SELECT id FROM ledger_lines LIMIT 1");
    const change = (cents: number) => market.look("UPDATE ledger_lines SET amount_cents = amount_cents + $2 WHERE id = $1", [line.id, cents]);
    await change(1);
    expect((await staff.get("/api/money")).body.ledgerBalances).toBe(false);
    await change(-1);
    await market.look("ALTER TABLE ledger_lines ENABLE TRIGGER USER");
    expect((await staff.get("/api/money")).body.ledgerBalances).toBe(true);
  });

  test("staff can read every entry back", async () => {
    const [{ n }] = await market.look("SELECT count(*)::int AS n FROM ledger_entries");
    let seen = 0;
    for (let next: string | null = ""; next !== null;) {
      const { body } = await staff.get(`/api/money/entries${next && `?after=${next}`}`);
      for (const entry of body.items) expect(entry.lines.reduce((sum: number, line: any) => sum + line.cents, 0)).toBe(0);
      seen += body.items.length;
      next = body.next;
    }
    expect(seen).toBe(n);
  });
});

describe("a farmer's listing", () => {
  const change = (id: string, body: object, key = newKey()) => nomsa.post(`/api/my/products/${id}/stock`, { reason: "Counted", ...body }, key);

  test("a correction sent twice adds crates once, also when some were sold between (FC-052)", async () => {
    const product = await crate(nomsa);
    const key = newKey(), body = { version: product.version, available: 12 };
    expect((await change(product.id, body, key)).body.available).toBe(12);
    await order(thandi, [product, 2]);
    expect(await change(product.id, body, key)).toMatchObject({ status: 200, body: { available: 10 } });
    expect((await change(product.id, { ...body, available: 13 }, key)).body).toEqual({ code: "key_used_before" });
    expect((await change(product.id, body)).body).toEqual({ code: "stock_changed" });
    expect((await change(product.id, body, {} as never)).status).toBe(400);
  });

  test("two corrections at once: one wins", async () => {
    const product = await crate(nomsa);
    const answers = await Promise.all([20, 30, 40].map((available) => change(product.id, { version: product.version, available })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
  });

  test("a correction does not put a paused listing back on sale", async () => {
    const product = await crate(nomsa);
    await nomsa.post(`/api/my/products/${product.id}/listing`, { listed: false });
    const { version } = (await nomsa.get("/api/my/products")).body.items.find((one: any) => one.id === product.id);
    expect((await change(product.id, { version, available: 5 })).body).toMatchObject({ available: 5, listed: false });
    expect((await thandi.post("/api/orders", cart([product, 1]), newKey())).status).toBe(409);
    expect((await nomsa.post(`/api/my/products/${product.id}/listing`, { listed: true })).body.listed).toBe(true);
  });

  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  test.each<[string, object, string]>([
    ["eggs for a year", { category: "hen_eggs", sellUntil: day(365) }, "sell_until_too_late"],
    ["harvested in 1990", { harvestedOn: "1990-01-01" }, "sell_until_too_late"],
    ["only an invisible character", { name: "\u200b" }, "not_understood"],
    ["text that turns around", { name: "Eggs \u202e" }, "not_understood"],
    ["a NUL", { name: "Eggs\u0000" }, "not_understood"],
    ["no letter or number", { name: "..." }, "not_understood"],
    ["raw milk and biltong as a vegetable", { name: "Raw milk and biltong" }, "needs_a_check"],
    ["wild mushrooms", { name: "Wild Mushrooms" }, "needs_a_check"],
  ])("refused: %s (FC-053, FC-012)", async (_, change, code) => {
    const product = { name: "Tomatoes", category: "vegetables", unit: "crate", priceCents: 8000, available: 1, harvestedOn: day(-1), sellUntil: day(150), ...change };
    expect(await nomsa.post("/api/my/products", product, newKey())).toEqual({ status: 400, body: { code } });
  });
  test.each(["Butternut", "Groenmielies", "Spinasie – vars", "Visible ripeness tomatoes"])("taken: %s", async (name) => {
    expect((await crate(nomsa, { name })).name).toBe(name);
  });

  test("each sold line keeps how VAT applied", async () => {
    await market.look("UPDATE sellers SET vat_registered = true WHERE farm_name = 'Sonop Eggs'");
    const made = await order(thandi, [await crate(nomsa), 1], [await crate(yusuf), 1]);
    await market.look("UPDATE sellers SET vat_registered = false");
    expect((await market.look("SELECT s.farm_name, l.vat_treatment FROM order_lines l JOIN sellers s ON s.person_id = l.seller_id WHERE l.part_id = ANY($1) ORDER BY 1",
      [made.parts.map((part) => part.id)])).map((row) => `${row.farm_name}: ${row.vat_treatment}`))
      .toEqual(["Groenkop Farm: seller_not_registered", "Sonop Eggs: zero_rated"]);
  });
});

describe("the way in (FC-038)", () => {
  const signIn = (url = market.running.url) => fetch(`${url}/api/demo/sign-in`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ personId: "00000000-0000-4000-8000-000000000001" }),
  });

  test("no script and no other site can use the cookie", async () => {
    const [cookie] = (await signIn()).headers.getSetCookie();
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=Strict/i);
  });

  test("a session ends by itself", async () => {
    const pieterAgain = await market.signIn("pieter");
    expect((await pieterAgain.get("/api/orders")).status).toBe(200);
    await market.look("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE person_id = '00000000-0000-4000-8000-000000000002'");
    expect((await pieterAgain.get("/api/orders")).status).toBe(401);
    pieter = await market.signIn("pieter");
  });

  test("it cannot be framed, guessed at or kept by a browser, and each answer has a number", async () => {
    const { headers } = await fetch(`${market.running.url}/api/products`);
    expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("it listens on this computer only", async () => {
    expect((market.running.app.getHttpServer().address() as { address: string }).address).toBe("127.0.0.1");
    const others = Object.values(networkInterfaces()).flat().filter((one) => one && !one.internal && one.family === "IPv4");
    for (const { address } of others as { address: string }[]) {
      await expect(fetch(market.running.url.replace("127.0.0.1", address))).rejects.toThrow();
    }
  });

  test("a refused role and a locked code are written down for staff", async () => {
    await thandi.get("/api/money");
    const { path } = await readyOrder();
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push((await nomsa.post(`${path}/collect`, { code: "999998" })).body?.code);
    const kinds = (await staff.get("/api/audit")).body.items.map((one: any) => one.kind);
    expect(answers).toContain("code_locked");
    expect(kinds).toContain("code_locked");
    expect(kinds).toContain("role_refused");
  });

  test("codes cannot be guessed from each other", async () => {
    const codes = (await market.look("SELECT code FROM collection_codes")).map((row) => row.code);
    expect(codes.length).toBeGreaterThan(6);
    expect(new Set(codes).size).toBeGreaterThan(codes.length - 2);
    expect(new Set(codes.map((code) => code[0])).size).toBeGreaterThan(2);
  });

  test("somebody who asks without end is stopped, and nobody else is", async () => {
    const strict = await Market.open({ REQUESTS_PER_MINUTE: "20" });
    try {
      const [buyer, other] = await Promise.all([strict.signIn("thandi"), strict.signIn("pieter")]);
      // A new minute may begin halfway, so ask enough for two.
      const answers = [];
      for (let i = 0; i < 45; i++) answers.push(await buyer.get("/api/orders"));
      expect(answers.filter((answer) => answer.status === 429).length).toBeGreaterThan(0);
      expect(answers.find((answer) => answer.status === 429)!.body).toEqual({ code: "too_many" });
      expect((await other.get("/api/orders")).status).toBe(200);
    } finally {
      await strict.close();
    }
  });
});
