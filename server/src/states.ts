import type { Action, State } from "../../shared/api.js";

// The only changes an order part can make. The database has the same list, in
// `part_moves`, and does what belongs to each: see 003_second_audit.up.sql. The
// order-lifecycle skill has it as a table.

export type By = "buyer" | "seller" | "staff" | "system";
export interface Move { from: readonly State[]; to: State; by: readonly By[] }

const moves = {
  payment_confirmed: { from: ["awaiting_payment"], to: "paid", by: ["system"] },
  not_paid_in_time: { from: ["awaiting_payment"], to: "expired", by: ["system"] },
  // Free until the farmer accepts. After a payment there is a limit; see orders.ts.
  buyer_cancelled: { from: ["awaiting_payment", "paid"], to: "cancelled", by: ["buyer"] },
  // Only once the farmer is late, and then it does not count for that limit.
  buyer_gave_up: { from: ["paid", "accepted"], to: "cancelled", by: ["buyer"] },
  seller_cancelled: { from: ["paid", "accepted", "ready"], to: "cancelled", by: ["seller"] },
  seller_accepted: { from: ["paid"], to: "accepted", by: ["seller"] },
  seller_did_not_accept: { from: ["paid"], to: "cancelled", by: ["system"] },
  seller_ready: { from: ["accepted"], to: "ready", by: ["seller"] },
  seller_was_not_ready: { from: ["accepted"], to: "cancelled", by: ["system"] },
  collected: { from: ["ready"], to: "fulfilled", by: ["seller"] },
  buyer_did_not_collect: { from: ["ready"], to: "completed", by: ["system"] },
  buyer_reported: { from: ["ready", "fulfilled"], to: "disputed", by: ["buyer"] },
  nothing_reported: { from: ["fulfilled"], to: "completed", by: ["system"] },
  // Only while the bank has the payment back, and the food was not handed over.
  payment_taken_back: { from: ["paid", "accepted", "ready"], to: "cancelled", by: ["staff"] },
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

export interface Facts {
  state: State;
  /** The reminder has passed. */
  late: boolean;
  handedOver: boolean;
  /** The farmer has given their side of the dispute. */
  answered: boolean;
  /** The buyer may still cancel a paid order; see orders.ts. */
  mayCancelPaid: boolean;
}

/** What somebody can do now. */
export function actionsFor(by: By, { state, late, handedOver, answered, mayCancelPaid }: Facts): Action[] {
  const when = (...all: [boolean, Action][]): Action[] => all.filter(([yes]) => yes).map(([, action]) => action);
  switch (by) {
    case "buyer": return when(
      [state === "awaiting_payment" || (state === "paid" && mayCancelPaid) || (state === "accepted" && late), "cancel"],
      [state === "ready" || state === "fulfilled", "report"]);
    case "seller": return when(
      [state === "paid", "accept"], [state === "accepted", "ready"],
      // Also in a dispute: the right code proves that the buyer was there.
      [state === "ready" || (state === "disputed" && !handedOver), "collect"],
      [state === "disputed" && !answered, "answer"],
      [state === "paid" || state === "accepted" || state === "ready", "cancel"]);
    case "staff": return when([state === "disputed", "decide"]);
    default: return [];
  }
}
