import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { PretendPayment } from "../../shared/api.js";
import type { Db } from "./db.js";
import { AppError, notFound } from "./errors.js";

/** Everything FarmConnect needs of a payment provider. A real one goes here. */
export interface PaymentProvider {
  /** The same id again changes nothing. */
  createPayment(id: string, amountCents: number, currency: string): Promise<void>;
  askPayment(id: string): Promise<ProviderPayment | null>;
  /** Nobody can pay it any more, unless they already have. Answers what it is now. */
  closePayment(id: string): Promise<ProviderPayment | null>;
  /** The same key again changes nothing. */
  refund(key: string, amountCents: number): Promise<void>;
  payOut(key: string, amountCents: number): Promise<void>;
  /** The provider's own list of every movement in rand, to compare with ours. */
  movements(): Promise<Movement[]>;
}
/** In cents, after the fee. Minus: it left our account there. */
export interface Movement { id: string; kind: "payment" | "reversal" | "refund" | "payout"; cents: number }
export interface ProviderPayment {
  state: "waiting" | "failed" | "paid" | "reversed"; amountCents: number; currency: string; feeCents: number;
}
export interface ProviderMessage {
  eventId: string; paymentId: string; kind: "paid" | "failed" | "reversed"; amountCents: number; currency: string;
}

const MAX_AGE_SECONDS = 300;

export function sign(secret: string, body: string | Buffer, seconds = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${seconds}.`).update(body).digest("hex");
  return `t=${seconds},v1=${mac}`;
}

/** True only for the exact bytes, signed by the provider, not long ago. */
export function signatureIsRight(secret: string, body: Buffer, header: string | undefined): boolean {
  const [, seconds, given] = header?.match(/^t=(\d{1,12}),v1=([0-9a-f]{64})$/) ?? [];
  if (!seconds || !given) return false;
  if (Math.abs(Date.now() / 1000 - Number(seconds)) > MAX_AGE_SECONDS) return false;
  const right = sign(secret, body, Number(seconds)).split("v1=")[1]!;
  return timingSafeEqual(Buffer.from(right, "hex"), Buffer.from(given, "hex"));
}

/** How the demo lets a payment go. */
export const HOWS = ["pay", "pay_twice_told", "pay_not_told", "pay_less", "decline", "take_back", "give_again"] as const;
export type How = (typeof HOWS)[number];

/**
 * Pretends to be another company. It has its own tables, is asked only through
 * the interface above, and tells us things only by signed messages over HTTP.
 * No real money, and nowhere to type a card number.
 */
export class PretendProvider implements PaymentProvider {
  /** For tests: the provider does not answer. */
  down = false;
  /** Where to send messages. Set when the server knows its port. */
  messagesUrl = "";

  constructor(private readonly db: Db, private readonly secret: string) {}

  private async ask<T>(work: Parameters<Db["as"]>[1]): Promise<T> {
    if (this.down) throw new AppError("provider_unreachable", 503);
    return (await this.db.as(null, work)) as T;
  }

  async createPayment(id: string, amountCents: number, currency: string): Promise<void> {
    await this.ask((tx) => tx.rows(
      `INSERT INTO pretend_provider.payments (id, amount_cents, currency, state)
       VALUES ($1, $2, $3, 'waiting') ON CONFLICT (id) DO NOTHING`, [id, amountCents, currency]));
  }

  async askPayment(id: string): Promise<ProviderPayment | null> {
    const row = await this.ask<any>((tx) =>
      tx.one("SELECT * FROM pretend_provider.payments WHERE id = $1", [id]));
    return row
      ? { state: row.state, amountCents: row.amount_cents, currency: row.currency, feeCents: row.fee_cents }
      : null;
  }

  async closePayment(id: string): Promise<ProviderPayment | null> {
    await this.ask((tx) => tx.rows(
      "UPDATE pretend_provider.payments SET state = 'failed' WHERE id = $1 AND state = 'waiting'", [id]));
    return this.askPayment(id);
  }

  refund(key: string, amountCents: number): Promise<void> { return this.transfer("refund", key, amountCents); }
  payOut(key: string, amountCents: number): Promise<void> { return this.transfer("payout", key, amountCents); }

  private async transfer(kind: string, key: string, amountCents: number): Promise<void> {
    await this.ask((tx) => tx.rows(
      `INSERT INTO pretend_provider.transfers (request_key, kind, amount_cents)
       VALUES ($1, $2, $3) ON CONFLICT (request_key) DO NOTHING`, [key, kind, amountCents]));
  }

  movements(): Promise<Movement[]> {
    return this.ask((tx) => tx.rows(
      `SELECT id::text, 'payment' AS kind, amount_cents - fee_cents AS cents FROM pretend_provider.payments WHERE state IN ('paid', 'reversed') AND currency = 'ZAR'
       UNION ALL SELECT id::text, 'reversal', -amount_cents FROM pretend_provider.payments WHERE state = 'reversed' AND currency = 'ZAR'
       UNION ALL SELECT request_key, kind, -amount_cents FROM pretend_provider.transfers`));
  }

  // The provider's own page ----------------------------------------------------

  async show(id: string): Promise<PretendPayment> {
    const payment = await this.askPayment(id);
    if (!payment) throw notFound();
    return { id, amountCents: payment.amountCents, state: payment.state };
  }

  async finish(id: string, how: How): Promise<PretendPayment> {
    const [from, to] = how === "take_back" ? ["paid", "reversed"] : how === "give_again" ? ["reversed", "paid"]
      : ["waiting", how === "decline" ? "failed" : "paid"];
    // An invented fee: 3% and one rand, and a part of a cent goes up.
    const row = await this.ask<any>((tx) => tx.one(
      `UPDATE pretend_provider.payments p SET state = $2, amount_cents = x.cents,
         fee_cents = CASE WHEN $2 = 'failed' THEN 0 ELSE ceil(x.cents * 0.03)::bigint + 100 END
       FROM (SELECT id, CASE WHEN $4 THEN greatest(amount_cents - 100, 1) ELSE amount_cents END AS cents
             FROM pretend_provider.payments WHERE id = $1 AND state = $3 FOR UPDATE) x
       WHERE p.id = x.id RETURNING p.*`, [id, to, from, how === "pay_less"]));
    if (row && how !== "pay_not_told" && how !== "give_again") {
      const message: ProviderMessage = {
        eventId: randomUUID(), paymentId: id, kind: to as ProviderMessage["kind"], amountCents: row.amount_cents, currency: row.currency,
      };
      await Promise.all([this.tell(message), how === "pay_twice_told" && this.tell(message)]);
    }
    return this.show(id);
  }

  private async tell(message: ProviderMessage): Promise<void> {
    const body = JSON.stringify(message);
    try {
      await fetch(this.messagesUrl, {
        method: "POST", body, signal: AbortSignal.timeout(5000),
        headers: { "content-type": "application/json", "x-provider-signature": sign(this.secret, body) },
      });
    } catch {
      // A lost message. FarmConnect asks by itself about payments that wait.
    }
  }
}
