import type { State } from "../../shared/api.js";
import type { Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { MOVES, type By, type MoveName } from "./states.js";
import { partById, type PartRow } from "./store.js";

/**
 * Makes one change to one part. The database does all that belongs to it, in
 * the same moment: the deadline, history, messages, code, stock and money.
 * Who asks and the state now are checked in the statement that changes it, so
 * of two people at once exactly one wins, and the database checks both again.
 *
 * Answers the part as it was, or null if this had already been done.
 */
export async function move(tx: Tx, partId: string, name: MoveName, by: By): Promise<PartRow | null> {
  const rule = MOVES[name];
  if (!rule.by.includes(by)) throw new AppError("not_allowed", 403);

  const before = await partById(tx, partId, true);
  if (!before || (by === "seller" && before.state === "awaiting_payment")) throw notFound();
  if (!rule.from.includes(before.state)) {
    const again = before.state === rule.to &&
      await tx.one("SELECT 1 FROM order_history WHERE part_id = $1 AND reason = $2", [partId, name]);
    if (again) return null;
    throw new AppError("not_possible_now", 409);
  }
  const changed = await tx.one<{ moved_why: string }>(
    `UPDATE order_parts SET state = $2 WHERE id = $1 AND state = $3
       AND CASE $4 WHEN 'buyer' THEN buyer_id = me() WHEN 'seller' THEN seller_id = me()
                   WHEN 'staff' THEN is_staff() ELSE true END
     RETURNING moved_why`, [partId, rule.to satisfies State, before.state, by]);
  // The database names the change itself. It must be the one that was meant.
  if (changed?.moved_why !== name) throw new AppError("not_possible_now", 409);
  return before;
}
