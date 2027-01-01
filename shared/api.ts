// What the server answers and the pages read. Never a database row.

export const STATES = [
  "awaiting_payment", "paid", "accepted", "ready", "fulfilled",
  "disputed", "completed", "cancelled", "expired",
] as const;
export type State = (typeof STATES)[number];

export type Role = "customer" | "farmer" | "staff";
export type Action = "accept" | "ready" | "collect" | "cancel" | "report" | "decide";

export interface Person { id: string; name: string; role: Role }
export interface Me extends Person { now: string }

export interface ProductView {
  id: string; name: string; unit: string; priceCents: number; available: number;
  harvestedOn: string; sellUntil: string; farmName: string; suburb: string; listed: boolean;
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
  /** Only for the buyer, once the farmer has accepted. */
  code?: string;
  lines: LineView[];
  deadlineAt: string | null;
  handedOver: boolean;
  refund: "requested" | "sent" | "stuck" | null;
  dispute: { reason: string; outcome: "refund_buyer" | "pay_seller" | null; decisionReason: string | null } | null;
  history: { to: State; reason: string; at: string }[];
  /** What the person asking may do now. The server checks again. */
  actions: Action[];
}

export interface OrderView {
  id: string; number: string; createdAt: string; totalCents: number;
  pickupPoint: { name: string; address: string };
  payment: "none" | "waiting" | "failed" | "paid";
  /** A payment that arrived too late, or a second time, and goes back. */
  extraRefund: "requested" | "sent" | "stuck" | null;
  parts: PartView[];
}

/** What a basket costs now. The page adds up no money itself. */
export interface Quote { totalCents: number; lines: { productId: string; totalCents: number }[] }

export interface PayoutView { id: string; orderNumber: string; amountCents: number; state: "requested" | "sent" | "stuck" }
export interface NoticeView { id: number; key: string; orderNumber: string; at: string }

export interface MoneyCheck {
  accounts: { account: string; cents: number }[];
  ledgerBalances: boolean;
  providerCents: number;
  matchesProvider: boolean;
  needsAttention: string[];
  entries: { id: string; kind: string; at: string; lines: { account: string; cents: number }[] }[];
}

export interface PretendPayment { id: string; amountCents: number; state: "waiting" | "failed" | "paid" }

export interface ApiError { code: string }
