import { randomUUID } from "node:crypto";
import pg from "pg";
import type { OrderView, PartView, ProductView } from "../shared/api.js";
import { start, type Running } from "../server/src/app.js";
import { readConfig } from "../server/src/config.js";
import { migrate } from "../server/src/migrate.js";
import { PEOPLE, seed } from "../server/src/seed.js";
import { database, SECRET, type TestDatabase } from "./database.js";

export class Market {
  private constructor(readonly database: TestDatabase, readonly running: Running) {}

  static async open(env: Record<string, string> = {}): Promise<Market> {
    const made = await database();
    await migrate(made.adminUrl, made.roles, made.password);
    await seed(made.adminUrl);
    // WORK_SECONDS 0: waiting work is done only when a test says so.
    const running = await start(readConfig({
      DATABASE_URL: made.appUrl, PRETEND_PROVIDER_SECRET: SECRET, PORT: "0", WORK_SECONDS: "0", ...env,
    }));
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

  /** What has to be true at any moment, whatever a test did. */
  async mustAddUp(): Promise<void> {
    const staff = await this.signIn("staff");
    const { body } = await staff.get("/api/money");
    const problems = [];
    if (!body.ledgerBalances) problems.push("the ledger does not balance");
    if (!body.matchesProvider) problems.push(`provider has ${body.providerCents}, ledger ${JSON.stringify(body.accounts)}`);
    const stock = await this.look(
      `SELECT p.id FROM products p JOIN stock_movements m ON m.product_id = p.id
       GROUP BY p.id HAVING sum(m.quantity) <> p.available`);
    if (stock.length) problems.push("stock and its movements disagree");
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
    harvestedOn: day(-1), sellUntil: day(300), ...change,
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
export const again = async (buyer: Caller, id: string): Promise<OrderView> => (await buyer.get(`/api/orders/${id}`)).body;
export const only = (made: OrderView): PartView => made.parts[0]!;
