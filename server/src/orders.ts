import { createHash, randomUUID } from "node:crypto";
import type {
  LineView, NoticeView, OrderView, PartView, PayoutView, ProductView, Quote, Role,
} from "../../shared/api.js";
import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db, Row, Tx } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { commissionOf } from "./money.js";
import { deadlines, move } from "./parts.js";
import { actionsFor, type By } from "./states.js";
import {
  addHistory, around, audit, numberOf, oneAtATime, partById, partsOfOrder, productsById,
  productsForSale, productsOf, type PartRow,
} from "./store.js";

export interface NewProduct {
  name: string; category: "vegetables" | "fruit" | "hen_eggs"; unit: string;
  priceCents: number; available: number; harvestedOn: string; sellUntil: string;
}
export interface Item { productId: string; quantity: number }
export interface Checkout { items: Item[]; expectedTotalCents: number }

const CODE_TRIES = 5;
const CODE_WAIT_HOURS = 0.25;

const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const productView = (row: Row): ProductView => ({
  id: row.id, name: row.name, unit: row.unit, priceCents: row.price_cents, available: row.available,
  harvestedOn: row.harvested_on, sellUntil: row.sell_until, farmName: row.farm_name, suburb: row.suburb,
  listed: row.listed,
});

/** Listings, orders and what people do with them. */
export class Orders {
  constructor(private readonly db: Db, private readonly clock: Clock, private readonly config: Config) {}

  // Listings ------------------------------------------------------------------

  async forSale(): Promise<ProductView[]> {
    return (await this.db.as(null, (tx) => productsForSale(tx, this.clock.today()))).map(productView);
  }

  async mine(sellerId: string): Promise<ProductView[]> {
    return (await this.db.as(sellerId, (tx) => productsOf(tx, sellerId))).map(productView);
  }

  async list(sellerId: string, key: string, product: NewProduct): Promise<ProductView> {
    const today = this.clock.today();
    if (product.harvestedOn > today) throw new AppError("harvest_in_future", 400);
    if (product.sellUntil < today) throw new AppError("sell_until_passed", 400);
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

  /** The farmer counted again: they sell at the gate as well. */
  async correctStock(
    sellerId: string, id: string, change: { was: number; available: number; listed: boolean; reason: string },
  ): Promise<ProductView> {
    return this.db.as(sellerId, async (tx) => {
      const row = await tx.one("SELECT available FROM products WHERE id = $1 AND seller_id = $2 FOR UPDATE", [id, sellerId]);
      if (!row) throw notFound();
      if (row.available !== change.was && row.available !== change.available) throw new AppError("stock_changed", 409);
      await tx.rows("UPDATE products SET available = $2, listed = $3 WHERE id = $1", [id, change.available, change.listed]);
      if (row.available !== change.available) {
        await tx.rows(
          "INSERT INTO stock_movements (product_id, kind, quantity, reason, created_at) VALUES ($1, 'corrected', $2, $3, $4)",
          [id, change.available - row.available, change.reason, this.clock.now()]);
      }
      return productView((await productsById(tx, [id]))[0]!);
    });
  }

  // Ordering ------------------------------------------------------------------

  async quote(buyerId: string, items: Item[]): Promise<Quote> {
    return this.db.as(buyerId, async (tx) => {
      const lines = (await this.priced(tx, items)).map(({ product, totalCents }) => ({ productId: product.id as string, totalCents }));
      return { lines, totalCents: lines.reduce((sum, line) => sum + line.totalCents, 0) };
    });
  }

  private async priced(tx: Tx, items: Item[]) {
    const products = new Map((await productsById(tx, items.map((item) => item.productId))).map((row) => [row.id, row]));
    return items.map(({ productId, quantity }) => {
      const product = products.get(productId);
      if (!product?.listed) throw new AppError("sold_out", 409);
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
          `INSERT INTO order_parts (id, order_id, buyer_id, seller_id, state, total_cents, commission_cents, deadline_at, created_at)
           VALUES ($1, $2, $3, $4, 'awaiting_payment', $5, $6, $7, $8)`,
          [partId, id, buyerId, sellerId, partTotal, commissionOf(partTotal, this.config.commissionBasisPoints),
            deadlines(this.config, "awaiting_payment", now).deadlineAt, now]);
        await addHistory(tx, partId, null, "awaiting_payment", "buyer", "ordered", now);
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
        const taken = await tx.one("SELECT take_stock($1, $2, $3) AS ok", [line.id, this.clock.today(), now]);
        if (!taken!.ok) throw new AppError("sold_out", 409);
      }
      return id;
    });
    return this.order(buyerId, orderId);
  }

  async orders(buyerId: string): Promise<OrderView[]> {
    return this.db.as(buyerId, async (tx) => this.orderViews(tx,
      await tx.rows("SELECT * FROM orders WHERE buyer_id = $1 ORDER BY created_at DESC, id LIMIT 50", [buyerId])));
  }

  async order(buyerId: string, id: string): Promise<OrderView> {
    return this.db.as(buyerId, async (tx) => {
      const row = await tx.one("SELECT * FROM orders WHERE id = $1 AND buyer_id = $2", [id, buyerId]);
      if (!row) throw notFound();
      return (await this.orderViews(tx, [row]))[0]!;
    });
  }

  /** The parts a farmer has to do with. Unpaid ones are not theirs yet. */
  async partsForSeller(sellerId: string): Promise<PartView[]> {
    return this.db.as(sellerId, async (tx) => this.partViews(tx, await tx.rows<PartRow>(
      `SELECT * FROM order_parts WHERE seller_id = $1 AND state NOT IN ('awaiting_payment', 'expired')
         AND NOT (state = 'cancelled' AND NOT EXISTS
           (SELECT 1 FROM order_history h WHERE h.part_id = order_parts.id AND h.to_state = 'paid'))
       ORDER BY created_at DESC, id LIMIT 100`, [sellerId]), "seller"));
  }

  async disputes(staffId: string): Promise<PartView[]> {
    return this.db.as(staffId, async (tx) => this.partViews(tx, await tx.rows<PartRow>(
      "SELECT * FROM order_parts WHERE id IN (SELECT part_id FROM disputes) ORDER BY deadline_at NULLS LAST, id LIMIT 100"),
    "staff"));
  }

  // What people do ------------------------------------------------------------

  async cancel(person: { id: string; role: Role }, partId: string): Promise<void> {
    const now = this.clock.now();
    await this.db.as(person.id, async (tx) => {
      if (person.role === "farmer") {
        await move(tx, this.config, now, partId, "seller_cancelled", "seller");
        return;
      }
      const part = await partById(tx, partId);
      if (!part) throw notFound();
      // Before the payment there is one amount for the whole order.
      const all = await partsOfOrder(tx, part.order_id, true);
      const mine = all.find((one) => one.id === partId)!;
      if (mine.state === "awaiting_payment") {
        for (const one of all) await move(tx, this.config, now, one.id, "buyer_cancelled", "buyer");
      } else if (mine.state === "accepted" && isLate(mine, now)) {
        await move(tx, this.config, now, partId, "buyer_gave_up", "buyer");
      } else {
        await move(tx, this.config, now, partId, "buyer_cancelled", "buyer");
      }
    });
  }

  accept(sellerId: string, partId: string): Promise<unknown> {
    return this.db.as(sellerId, (tx) => move(tx, this.config, this.clock.now(), partId, "seller_accepted", "seller"));
  }

  ready(sellerId: string, partId: string): Promise<unknown> {
    return this.db.as(sellerId, (tx) => move(tx, this.config, this.clock.now(), partId, "seller_ready", "seller"));
  }

  /** The buyer shows a code, and the farmer types it. */
  async collect(sellerId: string, partId: string, code: string): Promise<void> {
    const now = this.clock.now();
    // A wrong code is counted, so that transaction has to stay. Refuse after it.
    const refusal = await this.db.as(sellerId, async (tx): Promise<AppError | null> => {
      const part = await partById(tx, partId, true);
      if (!part || part.state === "awaiting_payment") throw notFound();
      if (part.state === "ready") {
        if (part.code_locked_until && part.code_locked_until > now) return new AppError("code_locked", 429);
        const right = await tx.one("SELECT code_is_right($1, $2) AS ok", [partId, code]);
        if (!right!.ok) {
          const lock = part.code_tries + 1 >= CODE_TRIES;
          await tx.rows("UPDATE order_parts SET code_tries = $2, code_locked_until = $3 WHERE id = $1",
            [partId, lock ? 0 : part.code_tries + 1, lock ? later(now, CODE_WAIT_HOURS) : null]);
          if (lock) await audit(tx, "code_locked", partId, now);
          return new AppError(lock ? "code_locked" : "code_wrong", lock ? 429 : 409);
        }
      }
      await move(tx, this.config, now, partId, "collected", "seller");
      return null;
    });
    if (refusal) throw refusal;
  }

  /** Something is wrong: the farmer was not there, or the food is not right. */
  async report(buyerId: string, partId: string, reason: string): Promise<void> {
    const now = this.clock.now();
    await this.db.as(buyerId, async (tx) => {
      if (!await move(tx, this.config, now, partId, "buyer_reported", "buyer")) return;
      await tx.rows("INSERT INTO disputes (part_id, reason, created_at) VALUES ($1, $2, $3)", [partId, reason, now]);
    });
  }

  async decide(staffId: string, partId: string, outcome: "refund_buyer" | "pay_seller", reason: string): Promise<void> {
    const now = this.clock.now();
    await this.db.as(staffId, async (tx) => {
      const name = outcome === "refund_buyer" ? "decided_for_buyer" : "decided_for_seller";
      if (!await move(tx, this.config, now, partId, name, "staff")) return;
      await tx.rows(
        "UPDATE disputes SET decided_by = $2, outcome = $3, decision_reason = $4, decided_at = $5 WHERE part_id = $1",
        [partId, staffId, outcome, reason, now]);
    });
  }

  // Reading -------------------------------------------------------------------

  async notices(personId: string): Promise<NoticeView[]> {
    const rows = await this.db.as(personId, (tx) =>
      tx.rows(`SELECT n.*, p.order_id FROM notices n JOIN order_parts p ON p.id = n.part_id
               WHERE n.person_id = $1 ORDER BY n.id DESC LIMIT 30`, [personId]));
    return rows.map((row) => ({ id: row.id, key: row.notice_key, orderNumber: numberOf(row.order_id), at: row.created_at.toISOString() }));
  }

  async payouts(sellerId: string): Promise<PayoutView[]> {
    const rows = await this.db.as(sellerId, (tx) =>
      tx.rows("SELECT * FROM payouts WHERE seller_id = $1 ORDER BY created_at DESC, id LIMIT 100", [sellerId]));
    return rows.map((row) => ({ id: row.id, orderNumber: numberOf(row.order_id), amountCents: row.amount_cents, state: row.state }));
  }

  private async orderViews(tx: Tx, orders: Row[]): Promise<OrderView[]> {
    const ids = [orders.map((order) => order.id)];
    const parts = await tx.rows<PartRow>("SELECT * FROM order_parts WHERE order_id = ANY($1) ORDER BY id", ids);
    const views = new Map((await this.partViews(tx, parts, "buyer")).map((view) => [view.id, view]));
    const payments = await tx.rows("SELECT * FROM payments WHERE order_id = ANY($1) ORDER BY created_at", ids);
    const extra = await tx.rows("SELECT order_id, state FROM refunds WHERE order_id = ANY($1) AND part_id IS NULL", ids);
    const places = new Map((await tx.rows("SELECT * FROM pickup_points")).map((row) => [row.id, row]));
    return orders.map((order) => {
      const own = payments.filter((payment) => payment.order_id === order.id);
      const last = own.find((payment) => payment.state === "paid") ?? own.at(-1);
      const place = places.get(order.pickup_point_id)!;
      return {
        id: order.id, number: numberOf(order.id), createdAt: order.created_at.toISOString(), totalCents: order.total_cents,
        pickupPoint: { name: place.name, address: place.address },
        payment: last ? (last.state === "held" ? "waiting" : last.state) : "none",
        extraRefund: extra.find((refund) => refund.order_id === order.id)?.state ?? null,
        parts: parts.filter((part) => part.order_id === order.id).map((part) => views.get(part.id)!),
      };
    });
  }

  private async partViews(tx: Tx, parts: PartRow[], by: By): Promise<PartView[]> {
    const { farms, lines, history, codes, refunds, disputes } = await around(tx, parts);
    const now = this.clock.now();
    return parts.map((part) => {
      const dispute = disputes.get(part.id)?.[0];
      const code = codes.get(part.id)?.[0]?.code;
      return {
        id: part.id, number: numberOf(part.order_id), farmName: farms.get(part.seller_id)!, state: part.state,
        totalCents: part.total_cents,
        ...(by !== "buyer" && { commissionCents: part.commission_cents }),
        ...(by === "buyer" && code && (part.state === "accepted" || part.state === "ready") && { code }),
        lines: (lines.get(part.id) ?? []).map((line): LineView => ({
          name: line.name, unit: line.unit, quantity: line.quantity, priceCents: line.price_cents,
          totalCents: line.total_cents, harvestedOn: line.harvested_on,
        })),
        deadlineAt: part.deadline_at?.toISOString() ?? null,
        handedOver: part.handover_at !== null,
        refund: refunds.get(part.id)?.[0]?.state ?? null,
        dispute: dispute ? { reason: dispute.reason, outcome: dispute.outcome, decisionReason: dispute.decision_reason } : null,
        history: (history.get(part.id) ?? []).map((row) => ({ to: row.to_state, reason: row.reason, at: row.created_at.toISOString() })),
        actions: actionsFor(by, part.state, isLate(part, now)),
      };
    });
  }
}

const isLate = (part: PartRow, now: Date): boolean =>
  part.reminded_at !== null || (part.remind_at !== null && part.remind_at <= now);
