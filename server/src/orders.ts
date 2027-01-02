import { createHash, randomUUID } from "node:crypto";
import type {
  AuditView, Cancels, LineView, NoticeView, OrderView, Page, PartView, PayoutView, ProductView, Quote, Role, Transfer,
} from "../../shared/api.js";
import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db, Row, Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { commissionOf } from "./money.js";
import { log } from "./log.js";
import { move } from "./parts.js";
import { LATE_TRIES, type Payments } from "./payments.js";
import { actionsFor, type By } from "./states.js";
import {
  around, audit, numberOf, oneAtATime, page, pageByLine, partById, partsOfOrder, productsById,
  productsForSale, productsOf, type Cursor, type PartRow,
} from "./store.js";

export interface NewProduct {
  name: string; category: "vegetables" | "fruit" | "hen_eggs"; unit: string;
  priceCents: number; available: number; harvestedOn: string; sellUntil: string;
}
export interface Item { productId: string; quantity: number }
export interface Checkout { items: Item[]; expectedTotalCents: number }

const CODE_TRIES = 5;
const CODE_WAIT = "15 minutes";

// How long food of each kind may be on sale after the harvest. First guesses:
// a grower knows better, and nothing in the law was looked up for them.
const MOST_DAYS = { vegetables: 180, fruit: 180, hen_eggs: 42 } as const;
// Not a check of what is in the crate. It stops an honest mistake. Words that
// end in milk are refused too ("rawmilk"), and a few names of plants are not.
const PLANTS = /\b(?:beef(?:steak)?\s+tomato(?:es)?|butter\s+(?:lettuce|beans?)|butterhead|juice\s+oranges?|juicing\s+\p{L}+|cream\s+of\s+tartar)\b/giu;
const NEEDS_A_CHECK = /(?:milk|melk)\b|\b(?:cream|room|yog(?:h)?urt|jogurt|amasi|maas|cheese|kaas|butter|biltong|droëwors|meat|vleis|beef|pork|lamb|mutton|chicken|hoender|fish|vis|sausages?|boerewors|mushrooms?|sampioen\p{L}*|honey|heuning|jam|konfyt|pickle[sd]?|atchar|juice|sap|bread|brood|rusks?|beskuit|cakes?|koek|canned|bottled|ingemaakte?|dried|gedroogde?|frozen|gevries\p{L}*|cooked|gekookte?)\b/iu;
const needsACheck = (...words: string[]): boolean => words.some((text) => NEEDS_A_CHECK.test(text.replace(PLANTS, "")));

/** Which of a long list: what still goes on, or what has ended. */
export type Which = "open" | "done";

const transfer = (row: Row): Transfer | "not_needed" =>
  row.state === "requested" && row.tries >= LATE_TRIES ? "late" : row.state;
const pageOf = async <A, B>(from: Page<A>, view: (items: A[]) => B[] | Promise<B[]>): Promise<Page<B>> =>
  ({ items: await view(from.items), next: from.next });

const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const productView = (row: Row): ProductView => ({
  id: row.id, name: row.name, unit: row.unit, priceCents: row.price_cents, available: row.available,
  harvestedOn: row.harvested_on, sellUntil: row.sell_until, farmName: row.farm_name, suburb: row.suburb,
  listed: row.listed, version: row.version,
});

/** Listings, orders and what people do with them. */
export class Orders {
  constructor(
    private readonly db: Db, private readonly clock: Clock, private readonly config: Config, private readonly payments: Payments,
  ) {}

  // Listings ------------------------------------------------------------------

  async forSale(after: Cursor | null): Promise<Page<ProductView>> {
    return pageOf(await this.db.as(null, (tx) => productsForSale(tx, this.clock.today(), after)), (rows) => rows.map(productView));
  }

  async mine(sellerId: string, after: Cursor | null): Promise<Page<ProductView>> {
    return pageOf(await this.db.as(sellerId, (tx) => productsOf(tx, sellerId, after)), (rows) => rows.map(productView));
  }

  async list(sellerId: string, key: string, product: NewProduct): Promise<ProductView> {
    const today = this.clock.today();
    if (product.harvestedOn > today) throw new AppError("harvest_in_future", 400);
    if (product.sellUntil < today) throw new AppError("sell_until_passed", 400);
    const days = (Date.parse(product.sellUntil) - Date.parse(product.harvestedOn)) / 86_400_000;
    if (days > MOST_DAYS[product.category]) throw new AppError("sell_until_too_late", 400);
    if (needsACheck(product.name, product.unit)) throw new AppError("needs_a_check", 400);
    const now = this.clock.now();
    return this.db.as(sellerId, async (tx) => {
      await oneAtATime(tx, key);
      const wanted = hash(product);
      const before = await tx.one("SELECT id, request_hash FROM products WHERE seller_id = $1 AND request_key = $2", [sellerId, key]);
      if (before && before.request_hash !== wanted) throw new AppError("key_used_before", 409);
      const id = before?.id ?? randomUUID();
      if (!before) {
        await tx.rows(
          `INSERT INTO products (id, seller_id, request_key, request_hash, name, category, unit, price_cents,
                                 available, harvested_on, sell_until, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [id, sellerId, key, wanted, product.name, product.category, product.unit, product.priceCents,
            product.available, product.harvestedOn, product.sellUntil, now]);
        await tx.rows(
          "INSERT INTO stock_movements (product_id, kind, quantity, created_at) VALUES ($1, 'listed', $2, $3)",
          [id, product.available, now]);
      }
      return productView((await productsById(tx, [id]))[0]!);
    });
  }

  /**
   * The farmer counted again: they sell at the gate as well. `version` is the
   * one they saw, so a sale meanwhile is not overwritten, and the key makes the
   * same request sent again do nothing.
   */
  async correctStock(
    sellerId: string, id: string, key: string, change: { version: number; available: number; reason: string },
  ): Promise<ProductView> {
    return this.db.as(sellerId, async (tx) => {
      await oneAtATime(tx, key);
      const wanted = hash([id, change]);
      const done = await tx.one("SELECT request_hash FROM done_requests WHERE person_id = $1 AND request_key = $2", [sellerId, key]);
      if (done && done.request_hash !== wanted) throw new AppError("key_used_before", 409);
      const row = await tx.one("SELECT available, version FROM products WHERE id = $1 AND seller_id = $2 FOR NO KEY UPDATE", [id, sellerId]);
      if (!row) throw notFound();
      if (!done) {
        if (row.version !== change.version) throw new AppError("stock_changed", 409);
        const now = this.clock.now();
        if (row.available !== change.available) {
          await tx.rows("UPDATE products SET available = $2 WHERE id = $1", [id, change.available]);
          await tx.rows(
            "INSERT INTO stock_movements (product_id, kind, quantity, reason, created_at) VALUES ($1, 'corrected', $2, $3, $4)",
            [id, change.available - row.available, change.reason, now]);
        }
        await tx.rows("INSERT INTO done_requests (person_id, request_key, request_hash, created_at) VALUES ($1, $2, $3, $4)",
          [sellerId, key, wanted, now]);
      }
      return productView((await productsById(tx, [id]))[0]!);
    });
  }

  /** On or off sale. Only when the farmer says so, never beside a new count. */
  async setListed(sellerId: string, id: string, listed: boolean): Promise<ProductView> {
    return this.db.as(sellerId, async (tx) => {
      const row = await tx.one("SELECT listed FROM products WHERE id = $1 AND seller_id = $2 FOR NO KEY UPDATE", [id, sellerId]);
      if (!row) throw notFound();
      if (row.listed !== listed) await tx.rows("UPDATE products SET listed = $2 WHERE id = $1", [id, listed]);
      return productView((await productsById(tx, [id]))[0]!);
    });
  }

  // Ordering ------------------------------------------------------------------

  async quote(buyerId: string, items: Item[]): Promise<Quote> {
    return this.db.as(buyerId, async (tx) => {
      const lines = (await this.priced(tx, items)).map(({ product, totalCents }) => ({ productId: product.id as string, totalCents }));
      const left = await this.cancelsLeft(tx, null, this.clock.now());
      return { lines, totalCents: lines.reduce((sum, line) => sum + line.totalCents, 0), cancels: this.cancels(left) };
    });
  }

  private async priced(tx: Tx, items: Item[]) {
    const products = new Map((await productsById(tx, items.map((item) => item.productId))).map((row) => [row.id, row]));
    return items.map(({ productId, quantity }) => {
      const product = products.get(productId);
      if (!product?.listed || product.sell_until < this.clock.today()) throw new AppError("no_longer_sold", 409);
      return { id: randomUUID(), product, quantity, totalCents: product.price_cents * quantity };
    });
  }

  async checkout(buyerId: string, key: string, wanted: Checkout): Promise<OrderView> {
    const items = [...wanted.items].sort((a, b) => (a.productId < b.productId ? -1 : 1));
    if (new Set(items.map((item) => item.productId)).size !== items.length) throw new AppError("not_understood", 400);
    const requestHash = hash([items, wanted.expectedTotalCents]);
    const now = this.clock.now();

    const orderId = await this.db.as(buyerId, async (tx) => {
      await oneAtATime(tx, key);
      const before = await tx.one("SELECT id, request_hash FROM orders WHERE buyer_id = $1 AND request_key = $2", [buyerId, key]);
      if (before && before.request_hash !== requestHash) throw new AppError("key_used_before", 409);
      if (before) return before.id as string;

      await oneAtATime(tx, "unpaid");
      const unpaid = await tx.one(
        "SELECT count(DISTINCT order_id) AS n FROM order_parts WHERE buyer_id = $1 AND state = 'awaiting_payment'", [buyerId]);
      if (unpaid!.n >= this.config.unpaidLimit) throw new AppError("unpaid_limit", 409);

      const lines = await this.priced(tx, items);
      const total = lines.reduce((sum, line) => sum + line.totalCents, 0);
      if (total !== wanted.expectedTotalCents) throw new AppError("price_changed", 409);

      const id = randomUUID();
      await tx.rows(
        `INSERT INTO orders (id, buyer_id, request_key, request_hash, pickup_point_id, total_cents, created_at)
         SELECT $1, $2, $3, $4, id, $5, $6 FROM pickup_points ORDER BY created_at LIMIT 1`,
        [id, buyerId, key, requestHash, total, now]);
      for (const [sellerId, own] of Map.groupBy(lines, (line) => line.product.seller_id as string)) {
        const partId = randomUUID();
        const partTotal = own.reduce((sum, line) => sum + line.totalCents, 0);
        await tx.rows(
          `INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, created_at)
           VALUES ($1, $2, $3, $4, 'awaiting_payment', $5, $6, $7)`,
          [partId, id, buyerId, sellerId, partTotal, commissionOf(partTotal, this.config.commissionBasisPoints), now]);
        for (const { id: lineId, product, quantity, totalCents } of own) {
          await tx.rows(
            `INSERT INTO order_lines (id, part_id, buyer_id, seller_id, product_id, name, unit, price_cents, quantity,
                                      total_cents, vat_treatment, harvested_on, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [lineId, partId, buyerId, sellerId, product.id, product.name, product.unit, product.price_cents, quantity,
              totalCents, product.vat_registered ? "zero_rated" : "seller_not_registered", product.harvested_on, now]);
        }
      }
      // In the order of the products, so that two checkouts never block each other.
      for (const line of lines) {
        const taken = await tx.one("SELECT take_stock($1) AS ok", [line.id]);
        if (!taken!.ok) throw new AppError("sold_out", 409);
      }
      return id;
    });
    return this.order(buyerId, orderId);
  }

  async orders(buyerId: string, which: Which, after: Cursor | null): Promise<Page<OrderView>> {
    return this.db.as(buyerId, async (tx) => pageOf(await page(tx,
      `SELECT o.* FROM orders o WHERE o.buyer_id = $1 AND $2 = EXISTS
         (SELECT 1 FROM order_parts p WHERE p.order_id = o.id AND p.deadline_at IS NOT NULL)`,
      [buyerId, which === "open"], "o.created_at", "last", after), (rows) => this.orderViews(tx, rows)));
  }

  async order(buyerId: string, id: string): Promise<OrderView> {
    return this.db.as(buyerId, async (tx) => {
      const row = await tx.one("SELECT * FROM orders WHERE id = $1 AND buyer_id = $2", [id, buyerId]);
      if (!row) throw notFound();
      return (await this.orderViews(tx, [row]))[0]!;
    });
  }

  /** The parts a farmer has to do with, most urgent first. Unpaid ones are not theirs yet. */
  async partsForSeller(sellerId: string, which: Which, after: Cursor | null): Promise<Page<PartView>> {
    return this.db.as(sellerId, async (tx) => pageOf(which === "open"
      ? await page<PartRow>(tx,
        "SELECT p.* FROM order_parts p WHERE p.seller_id = $1 AND p.deadline_at IS NOT NULL AND p.state <> 'awaiting_payment'",
        [sellerId], "p.deadline_at", "first", after)
      : await page<PartRow>(tx,
        `SELECT p.* FROM order_parts p WHERE p.seller_id = $1 AND p.deadline_at IS NULL
           AND EXISTS (SELECT 1 FROM order_history h WHERE h.part_id = p.id AND h.to_state = 'paid')`,
        [sellerId], "p.created_at", "last", after), (rows) => this.partViews(tx, rows, "seller")));
  }

  async disputes(staffId: string, which: Which, after: Cursor | null): Promise<Page<PartView>> {
    const from = "SELECT p.* FROM order_parts p JOIN disputes d ON d.part_id = p.id WHERE";
    return this.db.as(staffId, async (tx) => pageOf(which === "open"
      ? await page<PartRow>(tx, `${from} d.outcome IS NULL`, [], "p.deadline_at", "first", after)
      : await page<PartRow>(tx, `${from} d.outcome IS NOT NULL`, [], "p.created_at", "last", after),
    (rows) => this.partViews(tx, rows, "staff")));
  }

  // What people do ------------------------------------------------------------

  async cancel(person: { id: string; role: Role }, partId: string): Promise<void> {
    if (person.role === "farmer") {
      await this.db.as(person.id, (tx) => move(tx, partId, "seller_cancelled", "seller"));
      return;
    }
    const now = this.clock.now();
    const unpaid = await this.db.as(person.id, async (tx): Promise<string | null> => {
      await oneAtATime(tx, "cancel");
      const part = await partById(tx, partId);
      if (!part) throw notFound();
      // Before the payment there is one amount for the whole order.
      const all = await partsOfOrder(tx, part.order_id, true);
      const mine = all.find((one) => one.id === partId)!;
      const done = mine.state === "cancelled" && await tx.one(
        "SELECT 1 FROM order_history WHERE part_id = $1 AND reason IN ('buyer_cancelled', 'buyer_gave_up')", [partId]);
      if (done) return null;
      if (mine.state === "awaiting_payment") {
        await tx.rows("SELECT lock_stock($1)", [part.order_id]);
        for (const one of all) await move(tx, one.id, "buyer_cancelled", "buyer");
        return part.order_id;
      }
      if (isLate(mine, now)) {
        await move(tx, partId, "buyer_gave_up", "buyer");
        return null;
      }
      // FarmConnect pays the provider's fee for each of these, so not for ever.
      if (mine.state === "paid" && await this.cancelsLeft(tx, mine.order_id, now) === 0) throw new AppError("cancel_limit", 409);
      await move(tx, partId, "buyer_cancelled", "buyer");
      return null;
    });
    // Nobody can pay for it any more. If this fails, the jobs do it in a minute.
    if (unpaid) {
      await this.payments.askAboutOrder(person.id, unpaid)
        .catch((error) => log("warn", "payment_not_closed", { id: unpaid, error }));
    }
  }

  /** How many orders this buyer may still cancel at our cost. Another part of one counts once. */
  private async cancelsLeft(tx: Tx, orderId: string | null, now: Date): Promise<number> {
    const row = await tx.one("SELECT my_cancelled_orders($1, $2) AS n", [later(now, -24 * this.config.cancelDays), orderId]);
    return Math.max(0, this.config.cancelLimit - row!.n);
  }
  private cancels(left: number): Cancels {
    return { left, most: this.config.cancelLimit, days: this.config.cancelDays };
  }

  accept(sellerId: string, partId: string): Promise<unknown> {
    return this.db.as(sellerId, (tx) => move(tx, partId, "seller_accepted", "seller"));
  }

  ready(sellerId: string, partId: string): Promise<unknown> {
    return this.db.as(sellerId, (tx) => move(tx, partId, "seller_ready", "seller"));
  }

  /** The buyer shows a code, and the farmer types it. Also after a report: it proves that the buyer was there. */
  async collect(sellerId: string, partId: string, code: string): Promise<void> {
    const now = this.clock.now();
    // A wrong code is counted, so that transaction has to stay. Refuse after it.
    const refusal = await this.db.as(sellerId, async (tx): Promise<AppError | null> => {
      const part = await partById(tx, partId, true);
      if (!part || part.state === "awaiting_payment") throw notFound();
      const { answer } = (await tx.one("SELECT try_code($1, $2, $3, $4, $5::interval) AS answer",
        [partId, code, now, CODE_TRIES, CODE_WAIT]))!;
      switch (answer) {
        case "wrong": return new AppError("code_wrong", 409);
        case "locked": return new AppError("code_locked", 429);
        case "locks":
          await audit(tx, "code_locked", partId, now);
          return new AppError("code_locked", 429);
      }
      if (part.state !== "disputed") await move(tx, partId, "collected", "seller");
      return null;
    });
    if (refusal) throw refusal;
  }

  /** The farmer's side of a dispute. Said once, and it stays as it was said. */
  async answer(sellerId: string, partId: string, text: string): Promise<void> {
    await this.db.as(sellerId, async (tx) => {
      const part = await partById(tx, partId, true);
      if (!part || part.state === "awaiting_payment") throw notFound();
      const before = await tx.one("SELECT answer FROM dispute_answers WHERE part_id = $1", [partId]);
      if (before?.answer === text) return;
      if (before || part.state !== "disputed") throw new AppError("not_possible_now", 409);
      await tx.rows("INSERT INTO dispute_answers (part_id, seller_id, answer, created_at) VALUES ($1, $2, $3, $4)",
        [partId, sellerId, text, this.clock.now()]);
    });
  }

  /** Something is wrong: the farmer was not there, or the food is not right. */
  async report(buyerId: string, partId: string, reason: string): Promise<void> {
    const now = this.clock.now();
    await this.db.as(buyerId, async (tx) => {
      if (!await move(tx, partId, "buyer_reported", "buyer")) return;
      await tx.rows("INSERT INTO disputes (part_id, reason, created_at) VALUES ($1, $2, $3)", [partId, reason, now]);
    });
  }

  async decide(staffId: string, partId: string, outcome: "refund_buyer" | "pay_seller", reason: string): Promise<void> {
    const now = this.clock.now();
    await this.db.as(staffId, async (tx) => {
      const name = outcome === "refund_buyer" ? "decided_for_buyer" : "decided_for_seller";
      if (!await move(tx, partId, name, "staff")) return;
      await tx.rows(
        "UPDATE disputes SET decided_by = $2, outcome = $3, decision_reason = $4, decided_at = $5 WHERE part_id = $1",
        [partId, staffId, outcome, reason, now]);
      await audit(tx, `staff_${outcome}`, `${partId}: ${reason}`, now);
    });
  }

  // Reading -------------------------------------------------------------------

  async notices(personId: string, after: number | null): Promise<Page<NoticeView>> {
    return pageOf(await this.db.as(personId, (tx) => pageByLine(tx,
      "SELECT n.*, p.order_id FROM notices n JOIN order_parts p ON p.id = n.part_id WHERE n.person_id = $1", [personId], "n.id", after)),
    (rows) => rows.map((row) => ({ id: row.id, key: row.notice_key, orderNumber: numberOf(row.order_id), at: row.created_at.toISOString() })));
  }

  async payouts(sellerId: string, after: Cursor | null): Promise<Page<PayoutView>> {
    return pageOf(await this.db.as(sellerId, (tx) =>
      page(tx, "SELECT o.* FROM payouts o WHERE o.seller_id = $1", [sellerId], "o.created_at", "last", after)),
    (rows) => rows.map((row) => ({
      id: row.id, orderNumber: numberOf(row.order_id), amountCents: row.amount_cents, state: transfer(row) as Transfer,
    })));
  }

  /** Who did what: refusals, alerts, and everything staff decided. */
  async auditTrail(staffId: string, after: number | null): Promise<Page<AuditView>> {
    return this.db.as(staffId, async (tx) => {
      const page = await pageByLine(tx, "SELECT e.* FROM audit_events e WHERE true", [], "e.id", after);
      const names = new Map((await tx.rows("SELECT * FROM names_of($1)", [[...new Set(page.items.map((row) => row.person_id))].filter(Boolean)]))
        .map((row) => [row.id, row.name as string]));
      return pageOf(page, (rows) => rows.map((row) => ({
        id: row.id, kind: row.kind, detail: row.detail, at: row.created_at.toISOString(), by: names.get(row.person_id) ?? null,
      })));
    });
  }

  private async orderViews(tx: Tx, orders: Row[]): Promise<OrderView[]> {
    const ids = [orders.map((order) => order.id)];
    const parts = await tx.rows<PartRow>("SELECT * FROM order_parts WHERE order_id = ANY($1) ORDER BY id", ids);
    const payments = await tx.rows("SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY created_at", ids);
    const extra = await tx.rows("SELECT order_id, state, tries FROM refunds WHERE order_id = ANY($1) AND part_id IS NULL", ids);
    const places = new Map((await tx.rows("SELECT * FROM pickup_points")).map((row) => [row.id, row]));
    const now = this.clock.now();
    const left = new Map<string, number>();
    for (const id of new Set(parts.filter((part) => part.state === "paid").map((part) => part.order_id))) {
      left.set(id, await this.cancelsLeft(tx, id, now));
    }
    const views = new Map((await this.partViews(tx, parts, "buyer", left)).map((view) => [view.id, view]));
    return orders.map((order) => {
      const own = payments.filter((payment) => payment.order_id === order.id);
      const last = own.find((payment) => payment.state === "paid") ?? own.at(-1);
      const place = places.get(order.pickup_point_id)!;
      return {
        id: order.id, number: numberOf(order.id), createdAt: order.created_at.toISOString(), totalCents: order.total_cents,
        pickupPoint: { name: place.name, address: place.address },
        payment: last?.state ?? "none",
        extraRefund: extra.filter((refund) => refund.order_id === order.id).map((row) => transfer(row) as Transfer)[0] ?? null,
        cancels: left.has(order.id) ? this.cancels(left.get(order.id)!) : null,
        parts: parts.filter((part) => part.order_id === order.id).map((part) => views.get(part.id)!),
      };
    });
  }

  private async partViews(tx: Tx, parts: PartRow[], by: By, cancelsLeft?: Map<string, number>): Promise<PartView[]> {
    const { farms, lines, history, codes, refunds, disputes, onHold } = await around(tx, parts);
    const now = this.clock.now();
    return parts.map((part) => {
      const dispute = disputes.get(part.id)?.[0];
      const code = codes.get(part.id)?.[0]?.code;
      const showCode = part.handover_at === null && ["accepted", "ready", "disputed"].includes(part.state);
      const refund = refunds.get(part.id)?.[0];
      const late = isLate(part, now);
      return {
        id: part.id, number: numberOf(part.order_id), farmName: farms.get(part.seller_id)!, state: part.state,
        totalCents: part.total_cents,
        ...(by !== "buyer" && { commissionCents: part.commission_cents }),
        ...(by === "buyer" && code && showCode && { code }),
        lines: (lines.get(part.id) ?? []).map((line): LineView => ({
          name: line.name, unit: line.unit, quantity: line.quantity, priceCents: line.price_cents,
          totalCents: line.total_cents, harvestedOn: line.harvested_on,
        })),
        deadlineAt: part.deadline_at?.toISOString() ?? null,
        handedOver: part.handover_at !== null,
        onHold: onHold.has(part.id),
        refund: refund ? transfer(refund) : null,
        dispute: dispute ? {
          reason: dispute.reason, answer: dispute.answer, urgent: part.state === "disputed" && late,
          outcome: dispute.outcome, decisionReason: dispute.decision_reason,
        } : null,
        history: (history.get(part.id) ?? []).map((row) => ({ to: row.to_state, reason: row.reason, at: row.created_at.toISOString() })),
        actions: actionsFor(by, {
          state: part.state, late, handedOver: part.handover_at !== null, answered: Boolean(dispute?.answer),
          mayCancelPaid: late || (cancelsLeft?.get(part.order_id) ?? 0) > 0,
        }),
      };
    });
  }
}

const isLate = (part: PartRow, now: Date): boolean =>
  part.reminded_at !== null || (part.remind_at !== null && part.remind_at <= now);
