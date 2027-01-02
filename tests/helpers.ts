import { randomUUID } from "node:crypto";
import pg from "pg";
import type { OrderView, PartView, ProductView } from "../shared/api.js";
import { start, type Running } from "../server/src/app.js";
import { readConfig } from "../server/src/config.js";
import { migrate } from "../server/src/migrate.js";
import { PEOPLE, seed } from "../server/src/seed.js";
import { saveSettings } from "../server/src/settings.js";
import { database, settings, type TestDatabase } from "./database.js";

export class Market {
  private constructor(readonly database: TestDatabase, readonly running: Running) {}

  static async open(env: Record<string, string> = {}): Promise<Market> {
    const made = await database();
    await migrate(made.adminUrl, made.roles, made.passwords);
    await seed(made.adminUrl);
    // WORK_SECONDS 0: waiting work is done only when a test says so.
    const config = readConfig(settings(made, { WORK_SECONDS: "0", ...env }));
    await saveSettings(made.adminUrl, config);
    const running = await start(config);
    return new Market(made, running);
  }
  async close(): Promise<void> {
    await this.running.stop();
    await this.database.drop();
  }

  async signIn(who: keyof typeof PEOPLE): Promise<Caller> {
    const response = await fetch(`${this.running.url}/api/demo/sign-in`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ personId: PEOPLE[who].id }),
    });
    return new Caller(this.running.url, response.headers.getSetCookie()[0]!.split(";")[0]!);
  }
  stranger(): Caller { return new Caller(this.running.url); }
  work(): Promise<void> { return this.running.worker.work(); }
  async skip(hours: number): Promise<void> { await this.running.clock.skip(hours); await this.work(); }

  /** Asks the database directly, past every policy. */
  async look(sql: string, values: unknown[] = []): Promise<any[]> {
    const client = new pg.Client({ connectionString: this.database.adminUrl, options: "-c search_path=farmconnect" });
    await client.connect();
    try { return (await client.query(sql, values)).rows; } finally { await client.end(); }
  }

  /**
   * What has to be true at any moment, whatever a test did. Worked out here from
   * the tables, and not with the application's own check: a broken check that
   * always says yes must not make these tests say yes.
   */
  async mustAddUp(): Promise<void> {
    const problems: string[] = [];
    const empty = async (what: string, sql: string) => {
      const rows = await this.look(sql);
      if (rows.length) problems.push(`${what}: ${JSON.stringify(rows.slice(0, 3))}`);
    };
    await empty("an entry does not balance",
      "SELECT entry_id, sum(amount_cents) FROM ledger_lines GROUP BY entry_id HAVING sum(amount_cents) <> 0");
    await empty("stock and its movements disagree",
      `SELECT p.id FROM products p JOIN stock_movements m ON m.product_id = p.id
       GROUP BY p.id HAVING sum(m.quantity) <> p.available`);
    await empty("somebody got both a refund and a payout",
      "SELECT part_id FROM refunds JOIN payouts USING (part_id)");
    await empty("more went back than came in",
      `SELECT y.id FROM payments y JOIN refunds r ON r.payment_id = y.id
       GROUP BY y.id HAVING sum(r.amount_cents) > y.received_cents`);
    await empty("a transfer the provider does not have, or has for another amount",
      `SELECT x.id FROM (SELECT id, amount_cents FROM refunds WHERE state = 'sent'
         UNION ALL SELECT id, amount_cents FROM payouts WHERE state = 'sent') x
       LEFT JOIN pretend_provider.transfers t ON t.request_key = x.id::text AND t.amount_cents = x.amount_cents
       WHERE t.request_key IS NULL`);
    await empty("the provider has a transfer that nobody here asked for",
      `SELECT request_key FROM pretend_provider.transfers
       WHERE request_key NOT IN (SELECT id::text FROM refunds UNION ALL SELECT id::text FROM payouts)`);
    const [ledger] = await this.look("SELECT coalesce(sum(amount_cents), 0)::bigint AS cents FROM ledger_lines WHERE account = 'provider'");
    // Only what has reached us: a message may still be under way.
    const [provider] = await this.look(
      `SELECT (coalesce((SELECT sum(p.amount_cents - p.fee_cents) FROM pretend_provider.payments p JOIN payments y ON y.id = p.id
                         WHERE p.state IN ('paid', 'reversed') AND y.state = 'paid'), 0)
             - coalesce((SELECT sum(y.received_cents) FROM payments y WHERE y.reversal IN ('open', 'loss')), 0)
             - coalesce((SELECT sum(t.amount_cents) FROM pretend_provider.transfers t WHERE t.request_key IN
                 (SELECT id::text FROM refunds WHERE state = 'sent' UNION ALL SELECT id::text FROM payouts WHERE state = 'sent')), 0)
             + coalesce((SELECT sum(cents) FROM differences_explained WHERE ref NOT IN (SELECT id::text FROM payments
                 UNION ALL SELECT id::text FROM refunds UNION ALL SELECT id::text FROM payouts)), 0))::bigint AS cents`);
    if (ledger.cents !== provider.cents) problems.push(`the provider has ${provider.cents}, and the ledger ${ledger.cents}`);
    if (problems.length) throw new Error(problems.join("; "));
  }
}

export interface Answer { status: number; body: any }

export class Caller {
  constructor(readonly url: string, readonly cookie = "") {}
  get(path: string): Promise<Answer> { return this.ask("GET", path); }
  post(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Answer> {
    return this.ask("POST", path, body, headers);
  }
  async ask(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
    const response = await fetch(this.url + path, {
      method, headers: { cookie: this.cookie, ...(body !== undefined && { "content-type": "application/json" }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
}

export const newKey = () => ({ "idempotency-key": randomUUID() });

export async function crate(farmer: Caller, change: Partial<{ name: string; priceCents: number; available: number }> = {}): Promise<ProductView> {
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const { status, body } = await farmer.post("/api/my/products", {
    name: "Tomatoes", category: "vegetables", unit: "5 kg crate", priceCents: 8000, available: 10,
    harvestedOn: day(-1), sellUntil: day(150), ...change,
  }, newKey());
  if (status !== 201) throw new Error(JSON.stringify(body));
  return body;
}

export const cart = (...items: [product: ProductView, quantity: number][]) => ({
  items: items.map(([product, quantity]) => ({ productId: product.id, quantity })),
  expectedTotalCents: items.reduce((sum, [product, quantity]) => sum + product.priceCents * quantity, 0),
});

export async function order(buyer: Caller, ...items: [ProductView, number][]): Promise<OrderView> {
  const { status, body } = await buyer.post("/api/orders", cart(...items), newKey());
  if (status !== 201) throw new Error(JSON.stringify(body));
  return body;
}

/** Orders, pays, and has the payment confirmed. */
export async function paid(market: Market, buyer: Caller, ...items: [ProductView, number][]): Promise<OrderView> {
  const made = await order(buyer, ...items);
  await pay(buyer, made.id);
  await market.work();
  return again(buyer, made.id);
}
export async function pay(buyer: Caller, orderId: string, how = "pay"): Promise<string> {
  const { body } = await buyer.post(`/api/orders/${orderId}/pay`);
  await buyer.post(`/api/pretend-provider/payments/${body.paymentId}`, { how });
  return body.paymentId;
}
/** The provider takes money for an order that has ended, because we could not close its page. */
export async function unclosed(market: Market, work: () => Promise<unknown>): Promise<void> {
  const { provider } = market.running;
  provider.closePayment = (id) => provider.askPayment(id);
  try { await work(); } finally { delete (provider as { closePayment?: unknown }).closePayment; }
}
export const again = async (buyer: Caller, id: string): Promise<OrderView> => (await buyer.get(`/api/orders/${id}`)).body;
export const only = (made: OrderView): PartView => made.parts[0]!;
