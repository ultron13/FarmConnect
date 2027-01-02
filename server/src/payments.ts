import { randomUUID } from "node:crypto";
import type { Entry, MoneyCheck, Page, Problem, ProblemAction, Problems } from "../../shared/api.js";
import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db, Row, Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { log } from "./log.js";
import { move } from "./parts.js";
import type { PaymentProvider, ProviderMessage, ProviderPayment } from "./provider.js";
import { ALERTS, audit, numberOf, pageByLine, partsOfOrder } from "./store.js";

/** From this many failures on, staff see it. It is still tried. */
export const LATE_TRIES = 5;
const SLOWEST_HOURS = 24;
const GIVE_UP_HOURS = 7 * 24;
/** Most differences that one comparison tries to explain by itself. */
const MOST_ASKED = 200;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

type Difference = NonNullable<MoneyCheck["lastCheck"]>["differences"][number];

/**
 * Money coming in, going back and going out. `db` answers people, and `jobs`
 * is the only one that may say that money came or went.
 */
export class Payments {
  constructor(
    private readonly db: Db, private readonly jobs: Db, private readonly clock: Clock,
    private readonly config: Config, private readonly provider: PaymentProvider,
  ) {}

  /** Begins to pay, or goes on with the payment that is already waiting. */
  async start(buyerId: string, orderId: string): Promise<{ paymentId: string }> {
    const payment = await this.db.as(buyerId, async (tx) => {
      const parts = await partsOfOrder(tx, orderId, true);
      if (parts.length === 0 || parts[0]!.buyer_id !== buyerId) throw notFound();
      if (!parts.every((part) => part.state === "awaiting_payment")) throw new AppError("not_payable", 409);
      const open = await tx.one("SELECT * FROM payments WHERE order_id = $1 AND state IN ('waiting', 'held')", [orderId]);
      if (open?.state === "held") throw new AppError("payment_held", 409);
      if (open) return open;
      return (await tx.one(
        `INSERT INTO payments (id, order_id, buyer_id, amount_cents, currency, state, asked_at, created_at)
         SELECT $1, id, buyer_id, total_cents, 'ZAR', 'waiting', $3, $3 FROM orders WHERE id = $2 RETURNING *`,
        [randomUUID(), orderId, this.clock.now()]))!;
    });
    // After the transaction: never hold a database connection for somebody else.
    await this.provider.createPayment(payment.id, payment.amount_cents, payment.currency);
    return { paymentId: payment.id };
  }

  /** Saves a message whose signature was right. `finishMessage` does the work. */
  async receive(message: ProviderMessage): Promise<string> {
    const owner = await this.jobs.as(null, (tx) => tx.one("SELECT payment_buyer($1) AS id", [message.paymentId]));
    if (!owner!.id) {
      await this.jobs.as(null, (tx) => audit(tx, "message_for_unknown_payment", message.paymentId, this.clock.now()));
      throw notFound();
    }
    await this.jobs.as(owner!.id, (tx) => tx.rows(
      `INSERT INTO payment_messages (event_id, payment_id, buyer_id, kind, amount_cents, currency, state, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'received', $7) ON CONFLICT DO NOTHING`,
      [message.eventId, message.paymentId, owner!.id, message.kind, message.amountCents, message.currency, this.clock.now()]));
    return owner!.id;
  }

  /**
   * Safe to do again at any point: only a finished message is skipped. What it
   * says is a reason to ask the provider, and never more than that.
   */
  async finishMessage(buyerId: string, eventId: string): Promise<void> {
    const message = await this.jobs.as(buyerId, (tx) =>
      tx.one("SELECT * FROM payment_messages WHERE event_id = $1 AND state = 'received'", [eventId]));
    if (!message) return;
    const answer = await this.provider.askPayment(message.payment_id);
    await this.jobs.as(buyerId, async (tx) => {
      const open = await tx.one(
        "SELECT 1 FROM payment_messages WHERE event_id = $1 AND state = 'received' FOR UPDATE", [eventId]);
      if (!open) return;
      const payment = await this.locked(tx, message.payment_id);
      // A message that the provider itself does not confirm. If both name
      // another amount than ours, the payment is held, and staff see that.
      if (message.amount_cents !== answer?.amountCents || message.currency !== answer?.currency) {
        await audit(tx, "message_with_wrong_amount", payment.id, this.clock.now());
      }
      await this.apply(tx, payment, answer);
      await tx.rows("UPDATE payment_messages SET state = 'finished' WHERE event_id = $1", [eventId]);
    });
  }

  /**
   * Asks the provider, and believes the answer. Nobody can pay any more for an
   * order that has ended, so its payment page is closed.
   */
  async askAbout(buyerId: string, paymentId: string): Promise<void> {
    let answer = await this.provider.askPayment(paymentId);
    if (answer?.state === "waiting") {
      const ended = await this.jobs.as(buyerId, (tx) => tx.one(
        `SELECT 1 FROM payments y JOIN order_parts p ON p.order_id = y.order_id
         WHERE y.id = $1 AND p.state <> 'awaiting_payment'`, [paymentId]));
      if (ended) answer = await this.provider.closePayment(paymentId);
    }
    await this.jobs.as(buyerId, async (tx) => {
      const payment = await this.locked(tx, paymentId);
      await tx.rows("UPDATE payments SET asked_at = $2 WHERE id = $1 AND state = 'waiting'", [paymentId, this.clock.now()]);
      await this.apply(tx, payment, answer);
    });
  }

  /** Just before an unpaid order ends, and just after: what does the provider know? */
  async askAboutOrder(buyerId: string, orderId: string): Promise<void> {
    const open = await this.jobs.as(buyerId, (tx) =>
      tx.rows("SELECT id FROM payments WHERE order_id = $1 AND state = 'waiting'", [orderId]));
    for (const { id } of open) await this.askAbout(buyerId, id);
  }

  private async locked(tx: Tx, id: string): Promise<Row> {
    return (await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [id]))!;
  }

  /** Believes the provider's own answer, and never goes back from paid. */
  private async apply(tx: Tx, payment: Row, answer: ProviderPayment | null): Promise<void> {
    const now = this.clock.now();
    if (payment.outside_at !== null) return;
    if (payment.state === "paid") return this.applyReversal(tx, payment, answer);

    const came = answer !== null && (answer.state === "paid" || answer.state === "reversed") && answer.amountCents > 0;
    if (!came) {
      if (payment.state !== "waiting") return;
      const parts = await partsOfOrder(tx, payment.order_id);
      const over = answer === null ? parts.some((part) => part.state !== "awaiting_payment")
        : answer.state !== "waiting" || later(payment.created_at, GIVE_UP_HOURS) <= now;
      if (over) await tx.rows("UPDATE payments SET state = 'failed' WHERE id = $1", [payment.id]);
      return;
    }

    const reversed = answer.state === "reversed";
    const rand = answer.currency === payment.currency;
    if (!rand) {
      // Taken back before we ever counted it: nothing is left to settle.
      if (reversed && payment.state === "waiting") await tx.rows("UPDATE payments SET state = 'failed' WHERE id = $1", [payment.id]);
      if (!reversed && payment.state !== "held") await this.hold(tx, payment, null, 0);
      return;
    }
    if (!reversed && (payment.state === "held" || answer.amountCents !== payment.amount_cents)) {
      // Held since an older version, which did not keep what had come.
      if (payment.state !== "held" || payment.received_cents === null) await this.hold(tx, payment, answer.amountCents, answer.feeCents);
      return;
    }

    const parts = await partsOfOrder(tx, payment.order_id, true);
    const buys = !reversed && parts.every((part) => part.state === "awaiting_payment");
    // Too late, a second payment, or taken back already: it buys nothing, and
    // the database asks for a refund of the whole.
    await tx.rows(
      "UPDATE payments SET state = 'paid', used = $2, received_cents = $3, fee_cents = $4, paid_at = $5 WHERE id = $1",
      [payment.id, buys, answer.amountCents, answer.feeCents, now]);
    if (buys) for (const part of parts) await move(tx, part.id, "payment_confirmed", "system");
    if (reversed) await this.applyReversal(tx, await this.locked(tx, payment.id), answer);
  }

  private async hold(tx: Tx, payment: Row, cents: number | null, fee: number): Promise<void> {
    const now = this.clock.now();
    await tx.rows(
      "UPDATE payments SET state = 'held', received_cents = $2, fee_cents = $3, asked_at = $4, hold_ends_at = $5 WHERE id = $1",
      [payment.id, cents, fee, now, later(now, this.config.holdHours)]);
  }

  /**
   * The bank took it back, or gave it to us again, as often as it likes. Nothing
   * of the order is undone by itself: what goes out for it waits, and staff
   * decide. Where nothing is left to decide, the refund is simply not needed.
   */
  private async applyReversal(tx: Tx, payment: Row, answer: ProviderPayment | null): Promise<void> {
    const now = this.clock.now();
    const set = (reversal: string) =>
      tx.rows(`UPDATE payments SET reversal = $2, reversal_at = $3, reversals = reversals + $4 WHERE id = $1`,
        [payment.id, reversal, now, reversal === "open" ? 1 : 0]);
    if (answer?.state === "paid" && (payment.reversal === "open" || payment.reversal === "loss")) await set("restored");
    if (answer?.state !== "reversed" || payment.reversal === "open" || payment.reversal === "loss") return;
    await set("open");
    if (!await this.somethingToDecide(tx, payment)) await set("loss");
  }

  /** Food that may have been handed over, or a refund that went out as well. */
  private async somethingToDecide(tx: Tx, payment: Row): Promise<boolean> {
    const row = await tx.one(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM refunds WHERE payment_id = $1 AND state = 'sent')
         OR ($2 AND EXISTS (SELECT 1 FROM order_parts WHERE order_id = $3 AND state <> 'cancelled'))`,
      [payment.id, payment.used, payment.order_id]);
    return row !== undefined;
  }

  /** A held payment buys nothing. It goes back whole, by staff or by itself. */
  private async endHold(tx: Tx, paymentId: string): Promise<void> {
    const payment = await this.locked(tx, paymentId);
    if (payment?.state !== "held" || payment.received_cents === null) throw new AppError("not_possible_now", 409);
    await tx.rows("UPDATE payments SET state = 'paid', paid_at = $2 WHERE id = $1", [paymentId, this.clock.now()]);
  }

  endHoldByItself(buyerId: string, paymentId: string): Promise<void> {
    return this.jobs.as(buyerId, (tx) => this.endHold(tx, paymentId));
  }

  sendRefund(buyerId: string, id: string): Promise<void> {
    return this.send(buyerId, "refund", id, (row) => this.provider.refund(row.id, row.amount_cents));
  }
  sendPayout(sellerId: string, id: string): Promise<void> {
    return this.send(sellerId, "payout", id, (row) => this.provider.payOut(row.id, row.amount_cents));
  }

  /** Our id is the provider's key, so asking twice pays once. */
  private async send(
    personId: string, kind: "refund" | "payout", id: string, transfer: (row: Row) => Promise<void>,
  ): Promise<void> {
    const table = `${kind}s`;
    const find = `SELECT * FROM ${table} WHERE id = $1 AND state = 'requested'`;
    const row = await this.jobs.as(personId, (tx) => tx.one(find, [id]));
    if (!row) return;
    let became = "sent";
    try {
      // The last moment to hear that the bank has the money back.
      const payment = await this.paymentOf(personId, row);
      await this.askAbout(payment.buyerId, payment.id);
      const wait = await this.jobs.as(personId, (tx) => tx.one("SELECT must_wait($1, $2) AS yes", [kind, row.order_id]));
      if (wait!.yes) return;
      const lost = kind === "refund" && await this.jobs.as(personId, (tx) =>
        tx.one("SELECT 1 FROM payments WHERE id = $1 AND reversal = 'loss'", [payment.id]));
      // The bank already gave this buyer the money back.
      if (lost) became = "not_needed"; else await transfer(row);
    } catch (error) {
      log("warn", "transfer_failed", { kind, id, error });
      became = "requested";
    }
    await this.jobs.as(personId, async (tx) => {
      const now = this.clock.now();
      const open = await tx.one(`${find} FOR UPDATE`, [id]);
      if (!open) return;
      if (became !== "requested") {
        await tx.rows(`UPDATE ${table} SET state = $2, sent_at = $3 WHERE id = $1`, [id, became, now]);
        return;
      }
      // Never given up, only tried more slowly: 1, 2, 4, 8, 16 and then 24 hours.
      await tx.rows(`UPDATE ${table} SET tries = tries + 1, next_try_at = $2 WHERE id = $1`,
        [id, later(now, Math.min(2 ** Math.min(open.tries, 10), SLOWEST_HOURS))]);
    });
  }

  private async paymentOf(personId: string, row: Row): Promise<{ id: string; buyerId: string }> {
    if (row.payment_id) return { id: row.payment_id, buyerId: row.buyer_id };
    const part = await this.jobs.as(personId, (tx) => tx.one("SELECT buyer_id FROM order_parts WHERE id = $1", [row.part_id]));
    const payment = await this.jobs.as(part!.buyer_id, (tx) =>
      tx.one("SELECT id FROM payments WHERE order_id = $1 AND used", [row.order_id]));
    return { id: payment!.id, buyerId: part!.buyer_id };
  }

  // For staff ------------------------------------------------------------------

  /** Everything about money that waits for a person, and what they can do. */
  async problems(staffId: string): Promise<Problems> {
    const { money, alerts } = await this.db.as(staffId, async (tx) => ({
      money: await tx.rows("SELECT * FROM money_problems($1, $2)", [LATE_TRIES, this.clock.now()]),
      alerts: await tx.rows(
        `SELECT e.*, count(*) OVER () AS total FROM audit_events e WHERE e.kind = ANY($1)
           AND NOT EXISTS (SELECT 1 FROM alerts_seen s WHERE s.event_id = e.id) ORDER BY e.id LIMIT 100`, [ALERTS]),
    }));
    return {
      total: (money[0]?.total ?? 0) + (alerts[0]?.total ?? 0),
      items: [
        ...money.map((row): Problem => ({
          kind: row.kind, id: row.id, orderNumber: row.order_id && numberOf(row.order_id), cents: row.cents, since: row.since.toISOString(),
          actions: [...(row.may_cancel ? ["cancel_order"] as const : []), ...WAYS_OUT[row.kind as keyof typeof WAYS_OUT]],
        })),
        ...alerts.map((row): Problem => ({
          kind: row.kind, id: String(row.id), orderNumber: null, cents: null, since: row.created_at.toISOString(), actions: ["seen"],
        })),
      ],
    };
  }

  /** One way out, chosen by staff, with their reason in the audit trail. */
  async settle(staffId: string, id: string, action: ProblemAction, reason: string): Promise<void> {
    if (action === "restored") await this.askIfRestored(staffId, id);
    if (action === "compare") await this.reconcile();
    const now = this.clock.now();
    await this.db.as(staffId, async (tx) => {
      const changed = (rows: Row[]): void => {
        if (rows.length === 0) throw new AppError("not_possible_now", 409);
      };
      switch (action) {
        case "try_again": {
          const sql = (table: string) => `UPDATE ${table} SET next_try_at = $2 WHERE id = $1 AND state = 'requested' RETURNING id`;
          changed([...await tx.rows(sql("refunds"), [id, now]), ...await tx.rows(sql("payouts"), [id, now])]);
          break;
        }
        case "give_back": await this.endHold(tx, id); break;
        case "settled_outside":
          changed(await tx.rows(
            `UPDATE payments SET state = 'failed', outside_at = $2
             WHERE id = $1 AND state = 'held' AND received_cents IS NULL RETURNING id`, [id, now]));
          break;
        case "loss":
          changed(await tx.rows(
            "UPDATE payments SET reversal = 'loss', reversal_at = $2 WHERE id = $1 AND reversal = 'open' RETURNING id", [id, now]));
          break;
        case "cancel_order": await this.stopOrder(tx, id, now); break;
        case "explained": {
          const [, what, ref] = id.match(/^(payment|reversal|refund|payout):(.{1,100})$/) ?? [];
          const last = await tx.one("SELECT differences FROM reconciliations ORDER BY id DESC LIMIT 1");
          const found = (last?.differences as Difference[] | undefined)?.find((one) => one.what === what && one.id === ref);
          if (!found) throw new AppError("not_possible_now", 409);
          await tx.rows(
            "INSERT INTO differences_explained (what, ref, cents, person_id, note, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
            [what, ref, (found.theirs ?? 0) - (found.ours ?? 0), staffId, reason, now]);
          break;
        }
        case "seen":
          if (!/^\d{1,15}$/.test(id)) throw notFound();
          changed(await tx.rows(
            `INSERT INTO alerts_seen (event_id, person_id, note, created_at)
             SELECT id, $2, $3, $4 FROM audit_events WHERE id = $1 AND kind = ANY($5) ON CONFLICT DO NOTHING RETURNING event_id`,
            [id, staffId, reason, now, ALERTS]));
      }
      await audit(tx, `staff_${action}`, `${id}: ${reason}`, now);
    });
    // So that farmers need not wait for the next comparison.
    if (action === "explained") await this.reconcile();
  }

  /** Only the provider can say that the bank gave the money to us again. */
  private async askIfRestored(staffId: string, id: string): Promise<void> {
    const find = () => this.db.as(staffId, (tx) => tx.one("SELECT buyer_id, reversal FROM payments WHERE id = $1", [id]));
    const before = await find();
    if (before?.reversal !== "open") throw new AppError("not_possible_now", 409);
    await this.askAbout(before.buyer_id, id);
    if ((await find())!.reversal === "open") throw new AppError("provider_says_otherwise", 409);
  }

  /** What was not handed over is cancelled. Then the bank's refund is the buyer's refund. */
  private async stopOrder(tx: Tx, paymentId: string, now: Date): Promise<void> {
    const payment = await tx.one("SELECT * FROM payments WHERE id = $1 AND reversal = 'open' AND used", [paymentId]);
    if (!payment) throw new AppError("not_possible_now", 409);
    const parts = (await partsOfOrder(tx, payment.order_id, true)).filter((part) => ["paid", "accepted", "ready"].includes(part.state));
    if (parts.length === 0) throw new AppError("not_possible_now", 409);
    await tx.rows("SELECT lock_stock($1)", [payment.order_id]);
    for (const part of parts) await move(tx, part.id, "payment_taken_back", "staff");
    if (!await this.somethingToDecide(tx, payment)) {
      await tx.rows("UPDATE payments SET reversal = 'loss', reversal_at = $2 WHERE id = $1", [paymentId, now]);
    }
  }

  /**
   * Compares each movement with the provider's own list. What differs is asked
   * about first: a message may have been lost. What is still different is kept,
   * staff see it, and payouts that it concerns wait.
   */
  async reconcile(): Promise<void> {
    const asked = new Set<string>();
    for (;;) {
      const began = this.clock.now();
      const theirs = await this.provider.movements();
      const { differences, underWay, unsure } = await this.compare(theirs, began);
      const ask = [...differences, ...unsure].filter((one) => !asked.has(`${one.what} ${one.id}`)).slice(0, MOST_ASKED);
      let answered = false;
      for (const one of ask) {
        asked.add(`${one.what} ${one.id}`);
        answered = await this.askAboutDifference(one).catch((error) => {
          log("warn", "difference_not_asked", { what: one.what, id: one.id, error });
          return false;
        }) || answered;
      }
      if (answered && asked.size <= MOST_ASKED) continue;
      await this.jobs.as(null, (tx) => tx.rows(
        "INSERT INTO reconciliations (compared, under_way, differences, created_at) VALUES ($1, $2, $3, $4)",
        [theirs.length, underWay, JSON.stringify(differences), this.clock.now()]));
      return;
    }
  }

  private compare(theirs: Awaited<ReturnType<PaymentProvider["movements"]>>, began: Date) {
    return this.jobs.as(null, async (tx) => {
      const ours = new Map((await tx.rows("SELECT * FROM our_money()")).map((row) => [`${row.kind} ${row.id}`, row]));
      const differences: Difference[] = [], unsure: Difference[] = [];
      let underWay = 0;
      for (const { id, kind, cents } of theirs) {
        const own = ours.get(`${kind} ${id}`);
        ours.delete(`${kind} ${id}`);
        const one = { what: kind, id, orderId: own?.order_id ?? null, ours: own?.cents ?? null, theirs: cents };
        if (own && !own.settled && (own.cents === cents || kind === "payment")) {
          // They have done it, and the message or answer has not reached us yet.
          underWay++;
          unsure.push(one);
        } else if (own?.cents !== cents) differences.push(one);
      }
      for (const row of ours.values()) {
        if (!row.settled || row.cents === 0) continue;
        // Booked while the provider was making its list.
        if (row.at >= began) underWay++;
        else differences.push({ what: row.kind, id: row.id, orderId: row.order_id, ours: row.cents, theirs: null });
      }
      for (const one of differences) {
        if (one.orderId === null && UUID.test(one.id)) {
          one.orderId = (await tx.one("SELECT order_id FROM movement_of($1, $2)", [one.what, one.id]))?.order_id ?? null;
        }
      }
      return { differences, underWay, unsure };
    });
  }

  /** True if the answer changed something here, so that it is worth comparing again. */
  private async askAboutDifference({ what, id, theirs }: Difference): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const state = () => this.jobs.as(null, (tx) => tx.one("SELECT * FROM movement_of($1, $2)", [what, id]));
    const before = await state();
    if (!before) return false;
    if (what === "payment" || what === "reversal") {
      // One that waits is asked about every minute anyway.
      if (before.state === "waiting" || (before.state === "held" && before.cents !== null)) return false;
      await this.askAbout(before.person_id, id);
      return true;
    }
    if (theirs !== before.cents || before.state === "sent") return false;
    // It went out, and the answer to that was lost.
    return this.jobs.as(before.person_id, async (tx) => (await tx.rows(
      `UPDATE ${what}s SET state = 'sent', sent_at = $2 WHERE id = $1 AND state <> 'sent' RETURNING id`, [id, this.clock.now()])).length > 0);
  }

  /** For staff: does our ledger add up, and did the provider agree? */
  async check(staffId: string): Promise<MoneyCheck> {
    return this.db.as(staffId, async (tx) => {
      const accounts = await tx.rows<{ account: string; cents: number }>("SELECT * FROM ledger_accounts()");
      const last = await tx.one("SELECT * FROM reconciliations ORDER BY id DESC LIMIT 1");
      return {
        accounts,
        ledgerBalances: accounts.reduce((sum, row) => sum + row.cents, 0) === 0,
        lastCheck: last ? {
          at: last.created_at.toISOString(), compared: last.compared, underWay: last.under_way, differences: last.differences,
        } : null,
      };
    });
  }

  async entries(staffId: string, after: number | null): Promise<Page<Entry>> {
    const { items, next } = await this.db.as(staffId, (tx) => pageByLine(tx,
      `SELECT e.id, e.kind, e.order_id, e.created_at, e.line, (SELECT jsonb_agg(
         jsonb_build_object('account', l.account, 'cents', l.amount_cents) ORDER BY l.id) FROM ledger_lines l WHERE l.entry_id = e.id) AS lines
       FROM ledger_entries e WHERE true`, [], "e.line", after, 30));
    return {
      next,
      items: items.map((row) => ({
        id: row.id, kind: row.kind, orderNumber: row.order_id && numberOf(row.order_id), at: row.created_at.toISOString(), lines: row.lines,
      })),
    };
  }
}

const WAYS_OUT = {
  refund_late: ["try_again"], payout_late: ["try_again"], payment_held: ["give_back"],
  payment_other_currency: ["settled_outside"], payment_reversed: ["restored", "loss"],
  difference: ["explained"], difference_unknown: ["explained"], not_compared: ["compare"],
} as const satisfies Record<string, readonly ProblemAction[]>;
