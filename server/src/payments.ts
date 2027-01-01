import { randomUUID } from "node:crypto";
import type { MoneyCheck, Page, Problem, ProblemAction } from "../../shared/api.js";
import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db, Row, Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { move, requestRefund } from "./parts.js";
import type { PaymentProvider, ProviderMessage, ProviderPayment } from "./provider.js";
import { ALERTS, audit, numberOf, partsOfOrder } from "./store.js";

/** From this many failures on, staff see it. It is still tried. */
export const LATE_TRIES = 5;
const SLOWEST_HOURS = 24;
const GIVE_UP_HOURS = 7 * 24;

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

  /** No message came. Ask. */
  async askAbout(buyerId: string, paymentId: string): Promise<void> {
    const answer = await this.provider.askPayment(paymentId);
    await this.jobs.as(buyerId, async (tx) => {
      const payment = await this.locked(tx, paymentId);
      await tx.rows("UPDATE payments SET asked_at = $2 WHERE id = $1", [paymentId, this.clock.now()]);
      await this.apply(tx, payment, answer);
    });
  }

  /** The last moment before an unpaid order ends: what does the provider know? */
  async settleBeforeDeadline(buyerId: string, orderId: string): Promise<void> {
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
    if (payment.state === "paid") {
      // The bank took it back. Nothing is undone by itself: what goes out for
      // this order waits, and staff decide. See `settle`.
      if (answer?.state === "reversed" && payment.reversal === null) {
        await tx.rows("UPDATE payments SET reversal = 'open', asked_at = $2 WHERE id = $1", [payment.id, now]);
      }
      return;
    }
    if (payment.state === "held") return;
    const set = (state: string) => tx.rows("UPDATE payments SET state = $2 WHERE id = $1", [payment.id, state]);

    if (!answer || answer.state === "waiting") {
      if (payment.state === "waiting" && later(payment.created_at, GIVE_UP_HOURS) <= now) await set("failed");
      return;
    }
    if (answer.state === "failed" || answer.state === "reversed") {
      if (payment.state === "waiting") await set("failed");
      return;
    }
    const rand = answer.currency === payment.currency;
    if (!rand || answer.amountCents !== payment.amount_cents) {
      await tx.rows(
        "UPDATE payments SET state = 'held', received_cents = $2, fee_cents = $3, asked_at = $4, hold_ends_at = $5 WHERE id = $1",
        [payment.id, rand ? answer.amountCents : null, rand ? answer.feeCents : 0, now, later(now, this.config.holdHours)]);
      return;
    }

    const parts = await partsOfOrder(tx, payment.order_id, true);
    const inTime = parts.every((part) => part.state === "awaiting_payment");
    await tx.rows(
      "UPDATE payments SET state = 'paid', used = $2, received_cents = $3, fee_cents = $4, paid_at = $5 WHERE id = $1",
      [payment.id, inTime, answer.amountCents, answer.feeCents, now]);
    if (inTime) {
      for (const part of parts) await move(tx, this.config, now, part.id, "payment_confirmed", "system");
    } else {
      // Too late, or a second payment: it bought nothing, so it goes back whole.
      await this.giveBack(tx, payment, answer.amountCents, now);
    }
  }

  private giveBack(tx: Tx, payment: Row, cents: number, now: Date): Promise<void> {
    return requestRefund(tx, {
      paymentId: payment.id, orderId: payment.order_id, buyerId: payment.buyer_id, partId: null, cents, now,
    });
  }

  /** A held payment buys nothing. It goes back whole, by staff or by itself. */
  private async endHold(tx: Tx, paymentId: string): Promise<void> {
    const now = this.clock.now();
    const payment = await this.locked(tx, paymentId);
    if (payment?.state !== "held" || payment.received_cents === null) throw new AppError("not_possible_now", 409);
    await tx.rows("UPDATE payments SET state = 'paid', paid_at = $2 WHERE id = $1", [paymentId, now]);
    await this.giveBack(tx, payment, payment.received_cents, now);
  }

  endHoldByItself(buyerId: string, paymentId: string): Promise<void> {
    return this.jobs.as(buyerId, (tx) => this.endHold(tx, paymentId));
  }

  sendRefund(buyerId: string, id: string): Promise<void> {
    return this.send(buyerId, "refunds", id, (row) => this.provider.refund(row.id, row.amount_cents));
  }
  sendPayout(sellerId: string, id: string): Promise<void> {
    return this.send(sellerId, "payouts", id, (row) => this.provider.payOut(row.id, row.amount_cents));
  }

  /** Our id is the provider's key, so asking twice pays once. */
  private async send(
    personId: string, table: "refunds" | "payouts", id: string, transfer: (row: Row) => Promise<void>,
  ): Promise<void> {
    const find = `SELECT * FROM ${table} WHERE id = $1 AND state = 'requested'`;
    const row = await this.jobs.as(personId, (tx) => tx.one(find, [id]));
    if (!row) return;
    // The bank already gave this buyer the money back.
    const needless = table === "refunds" && await this.jobs.as(personId, (tx) =>
      tx.one("SELECT 1 FROM payments WHERE id = $1 AND reversal = 'loss'", [row.payment_id]));
    let sent = true;
    if (!needless) {
      try { await transfer(row); } catch { sent = false; }
    }
    await this.jobs.as(personId, async (tx) => {
      const now = this.clock.now();
      const open = await tx.one(`${find} FOR UPDATE`, [id]);
      if (!open) return;
      if (sent) {
        await tx.rows(`UPDATE ${table} SET state = $2, sent_at = $3 WHERE id = $1`, [id, needless ? "not_needed" : "sent", now]);
        return;
      }
      // Never given up, only tried more slowly: 1, 2, 4, 8, 16 and then 24 hours.
      await tx.rows(`UPDATE ${table} SET tries = tries + 1, next_try_at = $2 WHERE id = $1`,
        [id, later(now, Math.min(2 ** Math.min(open.tries, 10), SLOWEST_HOURS))]);
    });
  }

  // For staff ------------------------------------------------------------------

  /** Everything about money that waits for a person, and what they can do. */
  async problems(staffId: string): Promise<Problem[]> {
    const { money, alerts } = await this.db.as(staffId, async (tx) => ({
      money: await tx.rows("SELECT * FROM money_problems($1)", [LATE_TRIES]),
      alerts: await tx.rows(
        `SELECT e.* FROM audit_events e WHERE e.kind = ANY($1)
           AND NOT EXISTS (SELECT 1 FROM alerts_seen s WHERE s.event_id = e.id) ORDER BY e.id LIMIT 100`, [ALERTS]),
    }));
    return [
      ...money.map((row): Problem => ({
        kind: row.kind, id: row.id, orderNumber: numberOf(row.order_id), cents: row.cents,
        since: row.since.toISOString(), actions: WAYS_OUT[row.kind as keyof typeof WAYS_OUT],
      })),
      ...alerts.map((row): Problem => ({
        kind: row.kind, id: String(row.id), orderNumber: null, cents: null, since: row.created_at.toISOString(), actions: ["seen"],
      })),
    ];
  }

  /** One way out, chosen by staff, with their reason in the audit trail. */
  async settle(staffId: string, id: string, action: ProblemAction, reason: string): Promise<void> {
    const now = this.clock.now();
    if (action === "restored") {
      const answer = await this.provider.askPayment(id);
      if (answer?.state !== "paid") throw new AppError("provider_says_otherwise", 409);
    }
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
          changed(await tx.rows("UPDATE payments SET state = 'failed' WHERE id = $1 AND state = 'held' AND received_cents IS NULL RETURNING id", [id]));
          break;
        case "restored":
        case "loss":
          changed(await tx.rows("UPDATE payments SET reversal = $2 WHERE id = $1 AND reversal = 'open' RETURNING id", [id, action]));
          break;
        case "seen":
          if (!/^\d{1,15}$/.test(id)) throw notFound();
          changed(await tx.rows(
            `INSERT INTO alerts_seen (event_id, person_id, note, created_at)
             SELECT id, $2, $3, $4 FROM audit_events WHERE id = $1 AND kind = ANY($5) ON CONFLICT DO NOTHING RETURNING event_id`,
            [id, staffId, reason, now, ALERTS]));
      }
      await audit(tx, `staff_${action}`, `${id}: ${reason}`, now);
    });
  }

  /** Compares each movement with the provider's own list. Explains or reports it. */
  async reconcile(): Promise<void> {
    const theirs = await this.provider.movements();
    const now = this.clock.now();
    await this.jobs.as(null, async (tx) => {
      const ours = new Map((await tx.rows("SELECT * FROM our_money()")).map((row) => [`${row.kind} ${row.id}`, row]));
      const differences: { what: string; id: string; ours: number | null; theirs: number | null }[] = [];
      let underWay = 0;
      for (const { id, kind, cents } of theirs) {
        const own = ours.get(`${kind} ${id}`);
        ours.delete(`${kind} ${id}`);
        // They have done it, and the message or answer has not reached us yet.
        if (own && !own.settled) underWay++;
        else if (own?.cents !== cents) differences.push({ what: kind, id, ours: own?.cents ?? null, theirs: cents });
      }
      for (const row of ours.values()) {
        if (row.settled) differences.push({ what: row.kind, id: row.id, ours: row.cents, theirs: null });
      }
      await tx.rows(
        "INSERT INTO reconciliations (compared, under_way, differences, created_at) VALUES ($1, $2, $3, $4)",
        [theirs.length, underWay, JSON.stringify(differences), now]);
    });
  }

  /** For staff: does our ledger add up, and did the provider agree? */
  async check(staffId: string): Promise<MoneyCheck> {
    return this.db.as(staffId, async (tx) => {
      const accounts = await tx.rows<{ account: string; cents: number }>(
        "SELECT account, sum(amount_cents)::bigint AS cents FROM ledger_lines GROUP BY account ORDER BY account");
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

  async entries(staffId: string, after: number | null): Promise<Page<MoneyCheckEntry>> {
    const size = 30;
    const rows = await this.db.as(staffId, (tx) => tx.rows(
      `SELECT e.id, e.kind, e.order_id, e.created_at, min(l.id) AS line,
              jsonb_agg(jsonb_build_object('account', l.account, 'cents', l.amount_cents) ORDER BY l.id) AS lines
       FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
       GROUP BY e.id HAVING $1::bigint IS NULL OR min(l.id) < $1 ORDER BY min(l.id) DESC LIMIT $2`, [after, size + 1]));
    return {
      items: rows.slice(0, size).map((row) => ({
        id: row.id, kind: row.kind, orderNumber: numberOf(row.order_id), at: row.created_at.toISOString(), lines: row.lines,
      })),
      next: rows.length > size ? String(rows[size - 1]!.line) : null,
    };
  }
}
type MoneyCheckEntry = import("../../shared/api.js").Entry;

const WAYS_OUT = {
  refund_late: ["try_again"], payout_late: ["try_again"], payment_held: ["give_back"],
  payment_other_currency: ["settled_outside"], payment_reversed: ["restored", "loss"],
} as const satisfies Record<string, readonly ProblemAction[]>;
