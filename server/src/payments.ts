import { randomUUID } from "node:crypto";
import type { MoneyCheck } from "../../shared/api.js";
import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db, Row, Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { post, type Line } from "./ledger.js";
import { move, requestRefund } from "./parts.js";
import type { PaymentProvider, ProviderMessage, ProviderPayment } from "./provider.js";
import { audit, partsOfOrder } from "./store.js";

const TRIES = 5;
const GIVE_UP_HOURS = 7 * 24;

/** Money coming in, going back and going out. */
export class Payments {
  constructor(
    private readonly db: Db, private readonly clock: Clock,
    private readonly config: Config, private readonly provider: PaymentProvider,
  ) {}

  /** Begins to pay, or goes on with the payment that is already waiting. */
  async start(buyerId: string, orderId: string): Promise<{ paymentId: string }> {
    const payment = await this.db.as(buyerId, async (tx) => {
      const parts = await partsOfOrder(tx, orderId, true);
      if (parts.length === 0 || parts[0]!.buyer_id !== buyerId) throw notFound();
      if (!parts.every((part) => part.state === "awaiting_payment")) throw new AppError("not_payable", 409);
      const waiting = await tx.one("SELECT * FROM payments WHERE order_id = $1 AND state = 'waiting'", [orderId]);
      if (waiting) return waiting;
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
    const owner = await this.db.as(null, (tx) => tx.one("SELECT payment_buyer($1) AS id", [message.paymentId]));
    if (!owner!.id) {
      await this.db.as(null, (tx) => audit(tx, "message_for_unknown_payment", message.paymentId, this.clock.now()));
      throw notFound();
    }
    await this.db.as(owner!.id, (tx) => tx.rows(
      `INSERT INTO payment_messages (event_id, payment_id, buyer_id, kind, amount_cents, currency, state, created_at)
       SELECT $1, $2, $3, $4, $5, $6, 'received', $7
       WHERE NOT EXISTS (SELECT 1 FROM payment_messages WHERE event_id = $1) ON CONFLICT DO NOTHING`,
      [message.eventId, message.paymentId, owner!.id, message.kind, message.amountCents, message.currency, this.clock.now()]));
    return owner!.id;
  }

  /** Safe to do again at any point: only a finished message is skipped. */
  async finishMessage(buyerId: string, eventId: string): Promise<void> {
    const message = await this.db.as(buyerId, (tx) =>
      tx.one("SELECT * FROM payment_messages WHERE event_id = $1 AND state = 'received'", [eventId]));
    if (!message) return;
    const answer = await this.provider.askPayment(message.payment_id);
    await this.db.as(buyerId, async (tx) => {
      const open = await tx.one(
        "SELECT 1 FROM payment_messages WHERE event_id = $1 AND state = 'received' FOR UPDATE", [eventId]);
      if (!open) return;
      const payment = await this.locked(tx, message.payment_id);
      const wrong = message.amount_cents !== payment.amount_cents || message.currency !== payment.currency;
      if (wrong) {
        await audit(tx, "message_with_wrong_amount", eventId, this.clock.now());
      } else {
        await this.apply(tx, payment, answer);
      }
      await tx.rows("UPDATE payment_messages SET state = $2, held_reason = $3 WHERE event_id = $1",
        [eventId, wrong ? "held" : "finished", wrong ? "wrong_amount" : null]);
    });
  }

  /** No message came. Ask. */
  async askAbout(buyerId: string, paymentId: string): Promise<void> {
    const answer = await this.provider.askPayment(paymentId);
    await this.db.as(buyerId, async (tx) => {
      const payment = await this.locked(tx, paymentId);
      await tx.rows("UPDATE payments SET asked_at = $2 WHERE id = $1", [paymentId, this.clock.now()]);
      await this.apply(tx, payment, answer);
    });
  }

  private async locked(tx: Tx, id: string): Promise<Row> {
    return (await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [id]))!;
  }

  /** Believes the provider's own answer, and never goes back from paid. */
  private async apply(tx: Tx, payment: Row, answer: ProviderPayment | null): Promise<void> {
    if (payment.state === "paid" || payment.state === "held") return;
    const now = this.clock.now();
    const set = (state: string, used = false) =>
      tx.rows("UPDATE payments SET state = $2, used = $3 WHERE id = $1", [payment.id, state, used]);

    if (!answer || answer.state === "waiting") {
      if (later(payment.created_at, GIVE_UP_HOURS) <= now) await set("failed");
      return;
    }
    if (answer.amountCents !== payment.amount_cents || answer.currency !== payment.currency) {
      await audit(tx, "provider_has_another_amount", payment.id, now);
      return void await set("held");
    }
    if (answer.state === "failed") return void await set("failed");

    const parts = await partsOfOrder(tx, payment.order_id, true);
    const inTime = parts.every((part) => part.state === "awaiting_payment");
    await set("paid", inTime);
    const held: Line[] = inTime ? parts.map((part) => ["held", -part.total_cents]) : [["held", -payment.amount_cents]];
    await post(tx, { key: `paid:${payment.id}`, kind: "paid", orderId: payment.order_id, at: now }, [
      ["provider", payment.amount_cents - answer.feeCents], ["provider_fee", answer.feeCents], ...held,
    ]);
    if (inTime) {
      for (const part of parts) await move(tx, this.config, now, part.id, "payment_confirmed", "system");
    } else {
      // Too late, or a second payment: it bought nothing, so it goes back whole.
      await requestRefund(tx, {
        paymentId: payment.id, orderId: payment.order_id, buyerId: payment.buyer_id, partId: null,
        cents: payment.amount_cents, now,
      });
    }
  }

  sendRefund(buyerId: string, id: string): Promise<void> {
    return this.send(buyerId, "refunds", id, (row) => this.provider.refund(row.id, row.amount_cents),
      (row) => ["refund_sent", [["refund_owed", row.amount_cents], ["provider", -row.amount_cents]]]);
  }

  sendPayout(sellerId: string, id: string): Promise<void> {
    return this.send(sellerId, "payouts", id, (row) => this.provider.payOut(row.id, row.amount_cents),
      (row) => ["payout_sent", [["seller_owed", row.amount_cents, row.seller_id], ["provider", -row.amount_cents]]]);
  }

  /** Our id is the provider's key, so asking twice pays once. */
  private async send(
    personId: string, table: "refunds" | "payouts", id: string,
    transfer: (row: Row) => Promise<void>, entry: (row: Row) => [kind: string, lines: Line[]],
  ): Promise<void> {
    const find = `SELECT * FROM ${table} WHERE id = $1 AND state = 'requested'`;
    const row = await this.db.as(personId, (tx) => tx.one(find, [id]));
    if (!row) return;
    let sent = true;
    try { await transfer(row); } catch { sent = false; }
    await this.db.as(personId, async (tx) => {
      const now = this.clock.now();
      const open = await tx.one(`${find} FOR UPDATE`, [id]);
      if (!open) return;
      if (sent) {
        await tx.rows(`UPDATE ${table} SET state = 'sent' WHERE id = $1`, [id]);
        const [kind, lines] = entry(open);
        await post(tx, { key: `${kind}:${id}`, kind, orderId: open.order_id, at: now }, lines);
        return;
      }
      const stuck = open.tries + 1 >= TRIES;
      await tx.rows(`UPDATE ${table} SET tries = tries + 1, state = $2, next_try_at = $3 WHERE id = $1`,
        [id, stuck ? "stuck" : "requested", later(now, 1)]);
      if (stuck) await audit(tx, `${table}_stuck`, id, now);
    });
  }

  /** For staff: does our ledger add up, and does the provider agree? */
  async check(staffId: string): Promise<MoneyCheck> {
    const ours = await this.db.as(staffId, async (tx) => ({
      accounts: await tx.rows(
        "SELECT account, sum(amount_cents)::bigint AS cents FROM ledger_lines GROUP BY account ORDER BY account"),
      entries: await tx.rows(
        `SELECT e.id, e.kind, e.created_at, jsonb_agg(jsonb_build_object('account', l.account, 'cents', l.amount_cents) ORDER BY l.id) AS lines
         FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
         GROUP BY e.id ORDER BY e.created_at DESC, min(l.id) DESC LIMIT 30`),
      attention: await tx.rows(
        `SELECT kind FROM audit_events WHERE kind IN ('message_for_unknown_payment', 'message_with_wrong_amount',
           'provider_has_another_amount', 'refunds_stuck', 'payouts_stuck') ORDER BY id DESC LIMIT 20`),
    }));
    const providerCents = await this.provider.balanceCents();
    const accounts = ours.accounts.map((row) => ({ account: row.account, cents: row.cents }));
    return {
      accounts,
      ledgerBalances: accounts.reduce((sum, row) => sum + row.cents, 0) === 0,
      providerCents,
      matchesProvider: (accounts.find((row) => row.account === "provider")?.cents ?? 0) === providerCents,
      needsAttention: ours.attention.map((row) => row.kind),
      entries: ours.entries.map((row) => ({ id: row.id, kind: row.kind, at: row.created_at.toISOString(), lines: row.lines })),
    };
  }
}
