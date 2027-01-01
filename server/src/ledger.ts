import { randomUUID } from "node:crypto";
import type { Tx } from "./db.js";

// What each account means. Plus: we are owed it. Minus: we owe it.
//   provider      what the payment provider still holds for this marketplace
//   provider_fee  what the provider kept for its work
//   held          paid by a buyer, and the order has not ended yet
//   refund_owed   going back to a buyer
//   seller_owed   going to a seller
//   commission    what FarmConnect earned
export type Account = "provider" | "provider_fee" | "held" | "refund_owed" | "seller_owed" | "commission";
export type Line = [account: Account, cents: number, sellerId?: string];

/**
 * Writes one event. The same key a second time is an error, and the database
 * refuses an entry that does not add up to zero.
 */
export async function post(
  tx: Tx, entry: { key: string; kind: string; orderId: string; at: Date }, lines: Line[],
): Promise<void> {
  const id = randomUUID();
  await tx.rows(
    "INSERT INTO ledger_entries (id, event_key, kind, order_id, created_at) VALUES ($1, $2, $3, $4, $5)",
    [id, entry.key, entry.kind, entry.orderId, entry.at]);
  for (const [account, cents, sellerId] of lines) {
    if (cents === 0) continue;
    await tx.rows(
      "INSERT INTO ledger_lines (entry_id, account, seller_id, amount_cents, created_at) VALUES ($1, $2, $3, $4, $5)",
      [id, account, sellerId ?? null, cents, entry.at]);
  }
}
