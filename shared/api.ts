// What the server answers and the pages read. Never a database row.

export const STATES = [
  "awaiting_payment", "paid", "accepted", "ready", "fulfilled",
  "disputed", "completed", "cancelled", "expired",
] as const;
export type State = (typeof STATES)[number];

export type Role = "customer" | "farmer" | "staff";
export type Action = "accept" | "ready" | "collect" | "cancel" | "report" | "answer" | "decide";

/** Part of a long list. `next` asks for what comes after it. */
export interface Page<T> { items: T[]; next: string | null }

/** late: it failed several times, staff know, and it is still tried. */
export type Transfer = "requested" | "late" | "sent";

export interface Person { id: string; name: string; role: Role }
export interface Me extends Person { now: string }

export interface ProductView {
  id: string; name: string; unit: string; priceCents: number; available: number;
  harvestedOn: string; sellUntil: string; farmName: string; suburb: string; listed: boolean;
  /** Changes with every sale and correction. A correction names the one it saw. */
  version: number;
}

export interface LineView {
  name: string; unit: string; quantity: number; priceCents: number; totalCents: number;
  harvestedOn: string;
}

export interface PartView {
  /** `number` is the order's: the buyer and the farmer have to mean the same. */
  id: string; number: string; farmName: string; state: State; totalCents: number;
  /** Only for the seller and staff. */
  commissionCents?: number;
  /** Only for the buyer, from acceptance until the food is handed over. */
  code?: string;
  lines: LineView[];
  deadlineAt: string | null;
  handedOver: boolean;
  /** not_needed: the buyer's bank had already given it back. */
  refund: Transfer | "not_needed" | null;
  dispute: {
    reason: string; answer: string | null; urgent: boolean;
    outcome: "refund_buyer" | "pay_seller" | null; decisionReason: string | null;
  } | null;
  history: { to: State; reason: string; at: string }[];
  /** The bank took the payment back. Nobody hands anything over until it is settled. */
  onHold: boolean;
  /** What the person asking may do now. The server checks again. */
  actions: Action[];
}

export interface OrderView {
  id: string; number: string; createdAt: string; totalCents: number;
  pickupPoint: { name: string; address: string };
  /** held: the provider took another amount. It goes back, and buys nothing. */
  payment: "none" | "waiting" | "failed" | "paid" | "held";
  /** A payment that arrived too late, or a second time, and goes back. */
  extraRefund: Transfer | null;
  /** Only while a part may still be cancelled under this rule. */
  cancels: Cancels | null;
  parts: PartView[];
}

/** Orders this buyer may still cancel before the farmer accepts, if they cost a payment fee. */
export interface Cancels { left: number; most: number; days: number }
/** What a basket costs now. The page adds up no money itself. */
export interface Quote { totalCents: number; lines: { productId: string; totalCents: number }[]; cancels: Cancels }

export interface PayoutView { id: string; orderNumber: string; amountCents: number; state: Transfer }
export interface NoticeView { id: number; key: string; orderNumber: string; at: string }

export interface Problems { items: Problem[]; total: number }

export interface MoneyCheck {
  accounts: { account: string; cents: number }[];
  ledgerBalances: boolean;
  /** Each movement against the provider's own list. */
  lastCheck: {
    at: string; compared: number; underWay: number;
    /** `orderId`: null when it belongs to no order that we know. */
    differences: { what: string; id: string; orderId: string | null; ours: number | null; theirs: number | null }[];
  } | null;
}
export interface Entry { id: string; kind: string; orderNumber: string | null; at: string; lines: { account: string; cents: number }[] }

export const PROBLEM_ACTIONS = ["try_again", "give_back", "settled_outside", "restored", "loss", "cancel_order", "explained", "compare", "seen"] as const;
export type ProblemAction = (typeof PROBLEM_ACTIONS)[number];
/** Something about money that waits for a person, with what that person can do. */
export interface Problem {
  kind: string; id: string; orderNumber: string | null; cents: number | null; since: string; actions: readonly ProblemAction[];
}
export interface AuditView { id: number; kind: string; detail: string; at: string; /** A name. */ by: string | null }
export interface Health { database: boolean; jobs: boolean }

export interface PretendPayment { id: string; amountCents: number; state: "waiting" | "failed" | "paid" | "reversed" }

export interface ApiError { code: string }
