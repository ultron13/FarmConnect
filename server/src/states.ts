import type { Action, State } from "../../shared/api.js";

// The only changes an order part can make. Keep the table in the
// order-lifecycle skill the same as this one.

export type By = "buyer" | "seller" | "staff" | "system";
export interface Move { from: readonly State[]; to: State; by: readonly By[] }

const moves = {
  payment_confirmed: { from: ["awaiting_payment"], to: "paid", by: ["system"] },
  not_paid_in_time: { from: ["awaiting_payment"], to: "expired", by: ["system"] },
  buyer_cancelled: { from: ["awaiting_payment", "paid"], to: "cancelled", by: ["buyer"] },
  // Only once the farmer is late; see `mayCancel`.
  buyer_gave_up: { from: ["accepted"], to: "cancelled", by: ["buyer"] },
  seller_cancelled: { from: ["paid", "accepted", "ready"], to: "cancelled", by: ["seller"] },
  seller_accepted: { from: ["paid"], to: "accepted", by: ["seller"] },
  seller_did_not_accept: { from: ["paid"], to: "cancelled", by: ["system"] },
  seller_ready: { from: ["accepted"], to: "ready", by: ["seller"] },
  seller_was_not_ready: { from: ["accepted"], to: "cancelled", by: ["system"] },
  collected: { from: ["ready"], to: "fulfilled", by: ["seller"] },
  buyer_did_not_collect: { from: ["ready"], to: "completed", by: ["system"] },
  buyer_reported: { from: ["ready", "fulfilled"], to: "disputed", by: ["buyer"] },
  nothing_reported: { from: ["fulfilled"], to: "completed", by: ["system"] },
  decided_for_buyer: { from: ["disputed"], to: "cancelled", by: ["staff", "system"] },
  decided_for_seller: { from: ["disputed"], to: "completed", by: ["staff", "system"] },
} as const satisfies Record<string, Move>;

export type MoveName = keyof typeof moves;
export const MOVES: Record<MoveName, Move> = moves;

export const ENDS: readonly State[] = ["completed", "cancelled", "expired"];

/** What happens at the last deadline, if nobody did anything. */
export function atDeadline(state: State, handedOver: boolean): MoveName | null {
  switch (state) {
    case "awaiting_payment": return "not_paid_in_time";
    case "paid": return "seller_did_not_accept";
    case "accepted": return "seller_was_not_ready";
    case "ready": return "buyer_did_not_collect";
    case "fulfilled": return "nothing_reported";
    case "disputed": return handedOver ? "decided_for_seller" : "decided_for_buyer";
    default: return null;
  }
}

/** What somebody can do now. `late`: the reminder has passed. */
export function actionsFor(by: By, state: State, late: boolean): Action[] {
  if (by === "buyer") {
    if (state === "awaiting_payment" || state === "paid" || (state === "accepted" && late)) return ["cancel"];
    if (state === "ready" || state === "fulfilled") return ["report"];
  }
  if (by === "seller") {
    if (state === "paid") return ["accept", "cancel"];
    if (state === "accepted") return ["ready", "cancel"];
    if (state === "ready") return ["collect", "cancel"];
  }
  if (by === "staff" && state === "disputed") return ["decide"];
  return [];
}
