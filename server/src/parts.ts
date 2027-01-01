import { randomInt, randomUUID } from "node:crypto";
import type { State } from "../../shared/api.js";
import { later } from "./clock.js";
import type { Config } from "./config.js";
import type { Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { post } from "./ledger.js";
import { MOVES, type By, type MoveName } from "./states.js";
import { addHistory, notify, partById, type PartRow } from "./store.js";

/** When somebody is reminded, and when the part ends by itself. */
export function deadlines(config: Config, state: State, now: Date): { remindAt: Date | null; deadlineAt: Date | null } {
  const after = (remind: number | null, end: number) =>
    ({ remindAt: remind === null ? null : later(now, remind), deadlineAt: later(now, end) });
  switch (state) {
    case "awaiting_payment": return after(null, config.payMinutes / 60);
    case "paid": return after(config.acceptHours / 2, config.acceptHours);
    case "accepted": return after(config.readyHours / 2, config.readyHours);
    // The 24 hours to the no-show run from the reminder; see `remind`.
    case "ready": return after(config.collectHours, config.collectHours + config.noShowHours);
    case "fulfilled": return after(null, config.reportHours);
    case "disputed": return after(null, config.disputeHours);
    default: return { remindAt: null, deadlineAt: null };
  }
}

/** Who hears of it, and with which sentence. */
const TELL: Partial<Record<MoveName, ("buyer" | "seller")[]>> = {
  payment_confirmed: ["buyer", "seller"],
  not_paid_in_time: ["buyer"],
  buyer_cancelled: ["seller"],
  buyer_gave_up: ["seller"],
  seller_cancelled: ["buyer"],
  seller_accepted: ["buyer"],
  seller_did_not_accept: ["buyer", "seller"],
  seller_ready: ["buyer"],
  seller_was_not_ready: ["buyer", "seller"],
  collected: ["buyer"],
  buyer_did_not_collect: ["buyer", "seller"],
  buyer_reported: ["buyer", "seller"],
  decided_for_buyer: ["buyer", "seller"],
  decided_for_seller: ["buyer", "seller"],
};

/**
 * Makes one change to one part, with all that belongs to it: history, stock,
 * money and notices. Who asks and the state now are checked in the statement
 * that changes it, so of two people at once exactly one wins.
 *
 * Answers the part as it was, or null if this had already been done.
 */
export async function move(
  tx: Tx, config: Config, now: Date, partId: string, name: MoveName, by: By,
): Promise<PartRow | null> {
  const rule = MOVES[name];
  if (!rule.by.includes(by)) throw new AppError("not_allowed", 403);

  const before = await partById(tx, partId, true);
  if (!before || (by === "seller" && before.state === "awaiting_payment")) throw notFound();
  const { remindAt, deadlineAt } = deadlines(config, rule.to, now);
  const changed = await tx.one(
    `UPDATE order_parts SET state = $2, remind_at = $3, reminded_at = NULL, deadline_at = $4,
            handover_at = CASE WHEN $2 = 'fulfilled' THEN $5 ELSE handover_at END
     WHERE id = $1 AND state = ANY($6)
       AND CASE $7 WHEN 'buyer' THEN buyer_id = me() WHEN 'seller' THEN seller_id = me()
                   WHEN 'staff' THEN is_staff() ELSE true END
     RETURNING id`,
    [partId, rule.to, remindAt, deadlineAt, now, rule.from, by]);
  if (!changed) {
    const again = before.state === rule.to &&
      await tx.one("SELECT 1 FROM order_history WHERE part_id = $1 AND reason = $2", [partId, name]);
    if (again) return null;
    throw new AppError("not_possible_now", 409);
  }
  await addHistory(tx, partId, before.state, rule.to, by, name, now);

  const paid = before.state !== "awaiting_payment";
  if (rule.to === "accepted") {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    await tx.rows("SELECT make_code($1, $2, $3)", [partId, code, now]);
  }
  if (rule.to === "cancelled" && paid) await refundPart(tx, before, now);
  if (rule.to === "completed") await settle(tx, before, now);
  // Food that was kept ready until somebody complained is not sold again.
  if ((rule.to === "cancelled" || rule.to === "expired") && before.state !== "disputed") {
    await tx.rows("SELECT return_stock($1, $2, $3)", [partId, name === "seller_cancelled", now]);
  }
  for (const who of TELL[name] ?? []) {
    await notify(tx, who === "buyer" ? before.buyer_id : before.seller_id, partId, `${name}.${who}`, now);
  }
  return before;
}

/** The buyer's money goes back. A job asks the provider afterwards. */
async function refundPart(tx: Tx, part: PartRow, now: Date): Promise<void> {
  const payment = await tx.one("SELECT payment_of_part($1) AS id", [part.id]);
  await requestRefund(tx, {
    paymentId: payment!.id, orderId: part.order_id, buyerId: part.buyer_id, partId: part.id, cents: part.total_cents, now,
  });
}

export async function requestRefund(tx: Tx, refund: {
  paymentId: string; orderId: string; buyerId: string; partId: string | null; cents: number; now: Date;
}): Promise<void> {
  const id = randomUUID();
  await tx.rows(
    `INSERT INTO refunds (id, payment_id, order_id, buyer_id, part_id, amount_cents, state, next_try_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'requested', $7, $7)`,
    [id, refund.paymentId, refund.orderId, refund.buyerId, refund.partId, refund.cents, refund.now]);
  await post(tx, { key: `refund-requested:${id}`, kind: "refund_requested", orderId: refund.orderId, at: refund.now },
    [["held", refund.cents], ["refund_owed", -refund.cents]]);
}

/** The order ended well: the seller is owed their share, and we have ours. */
async function settle(tx: Tx, part: PartRow, now: Date): Promise<void> {
  const id = randomUUID();
  const share = part.total_cents - part.commission_cents;
  await post(tx, { key: `settled:${part.id}`, kind: "settled", orderId: part.order_id, at: now }, [
    ["held", part.total_cents],
    ["seller_owed", -share, part.seller_id],
    ["commission", -part.commission_cents],
  ]);
  await tx.rows(
    `INSERT INTO payouts (id, order_id, part_id, seller_id, amount_cents, state, next_try_at, created_at)
     VALUES ($1, $2, $3, $4, $5, 'requested', $6, $6)`,
    [id, part.order_id, part.id, part.seller_id, share, now]);
}
