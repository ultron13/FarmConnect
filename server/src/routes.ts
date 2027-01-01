import {
  Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req, Res, type RawBodyRequest,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import type { Me, Person } from "../../shared/api.js";
import { Access, Asking, CLOCK, COOKIE, hashOf, newToken, SESSION_HOURS, tokenOf } from "./access.js";
import type { Clock } from "./clock.js";
import type { Config } from "./config.js";
import { Db } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { Orders } from "./orders.js";
import { Payments } from "./payments.js";
import { HOWS, PretendProvider, signatureIsRight } from "./provider.js";
import { Worker } from "./worker.js";

export const CONFIG = Symbol("config");

// An unknown field is an error: nobody may think that a price or role they
// sent was taken.
const words = (most: number) => z.string().trim().min(1).max(most);
const day = z.iso.date();
const Product = z.strictObject({
  name: words(80), category: z.enum(["vegetables", "fruit", "hen_eggs"]), unit: words(40),
  priceCents: z.int().min(100).max(10_000_000), available: z.int().min(0).max(100_000),
  harvestedOn: day, sellUntil: day,
});
const Stock = z.strictObject({
  was: z.int().min(0), available: z.int().min(0).max(100_000), listed: z.boolean(), reason: words(200),
});
const Items = z.array(z.strictObject({ productId: z.uuid(), quantity: z.int().min(1).max(1000) })).min(1).max(50);
const NewOrder = z.strictObject({
  items: Items,
  expectedTotalCents: z.int().positive(),
});
const Message = z.object({
  eventId: words(100), paymentId: z.uuid(), kind: z.enum(["paid", "failed"]),
  amountCents: z.int(), currency: z.string().max(10),
});

const idOf = (text: string): string => {
  const id = z.uuid().safeParse(text);
  if (!id.success) throw notFound();
  return id.data;
};
const keyOf = (text: string | undefined): string => {
  const key = z.uuid().safeParse(text);
  if (!key.success) throw new AppError("key_missing", 400);
  return key.data;
};

@Controller("api")
export class DemoRoutes {
  constructor(
    @Inject(Db) private readonly db: Db, @Inject(CLOCK) private readonly clock: Clock,
    @Inject(Worker) private readonly worker: Worker,
  ) {}

  /** The invented people. Choosing one stands in for signing in. */
  @Get("demo/people") @Access("everybody")
  people(): Promise<Person[]> {
    return this.db.as(null, (tx) => tx.rows<any>("SELECT * FROM demo_people()"));
  }

  @Post("demo/sign-in") @HttpCode(200) @Access("everybody")
  async signIn(@Body() body: unknown, @Res({ passthrough: true }) response: Response): Promise<Person> {
    const { personId } = z.strictObject({ personId: z.uuid() }).parse(body);
    const person = (await this.people()).find((one) => one.id === personId);
    if (!person) throw notFound();
    const token = newToken();
    await this.db.as(null, (tx) => tx.rows("SELECT open_session($1, $2, $3)", [hashOf(token), person.id, SESSION_HOURS]));
    response.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", path: "/", maxAge: SESSION_HOURS * 3_600_000 });
    return person;
  }

  @Post("demo/sign-out") @HttpCode(204) @Access("everybody")
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const token = tokenOf(request);
    if (token) await this.db.as(null, (tx) => tx.rows("SELECT close_session($1)", [hashOf(token)]));
    response.clearCookie(COOKIE, { httpOnly: true, sameSite: "strict", path: "/" });
  }

  @Get("me") @Access("customer", "farmer", "staff")
  me(@Asking() person: Person): Me {
    return { ...person, now: this.clock.now().toISOString() };
  }

  /** Lets the demo's time pass, and everything that was due happen. */
  @Post("demo/skip") @HttpCode(204) @Access("customer", "farmer", "staff")
  async skip(@Body() body: unknown): Promise<void> {
    await this.clock.skip(z.strictObject({ hours: z.int().min(1).max(24 * 7) }).parse(body).hours);
    await this.worker.work();
  }
}

@Controller("api")
export class MarketRoutes {
  constructor(
    @Inject(Orders) private readonly orders: Orders, @Inject(Payments) private readonly payments: Payments,
  ) {}

  @Get("products") @Access("everybody")
  products() { return this.orders.forSale(); }

  @Get("my/products") @Access("farmer")
  mine(@Asking() me: Person) { return this.orders.mine(me.id); }

  @Post("my/products") @Access("farmer")
  list(@Asking() me: Person, @Headers("idempotency-key") key: string, @Body() body: unknown) {
    return this.orders.list(me.id, keyOf(key), Product.parse(body));
  }

  @Post("my/products/:id/stock") @HttpCode(200) @Access("farmer")
  stock(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    return this.orders.correctStock(me.id, idOf(id), Stock.parse(body));
  }

  @Post("quote") @HttpCode(200) @Access("customer")
  quote(@Asking() me: Person, @Body() body: unknown) {
    return this.orders.quote(me.id, z.strictObject({ items: Items }).parse(body).items);
  }

  @Post("orders") @Access("customer")
  checkout(@Asking() me: Person, @Headers("idempotency-key") key: string, @Body() body: unknown) {
    return this.orders.checkout(me.id, keyOf(key), NewOrder.parse(body));
  }

  @Get("orders") @Access("customer")
  all(@Asking() me: Person) { return this.orders.orders(me.id); }

  @Get("orders/:id") @Access("customer")
  order(@Asking() me: Person, @Param("id") id: string) { return this.orders.order(me.id, idOf(id)); }

  @Post("orders/:id/pay") @HttpCode(200) @Access("customer")
  pay(@Asking() me: Person, @Param("id") id: string) { return this.payments.start(me.id, idOf(id)); }

  @Get("parts") @Access("farmer")
  parts(@Asking() me: Person) { return this.orders.partsForSeller(me.id); }

  @Post("parts/:id/accept") @HttpCode(204) @Access("farmer")
  async accept(@Asking() me: Person, @Param("id") id: string) { await this.orders.accept(me.id, idOf(id)); }

  @Post("parts/:id/ready") @HttpCode(204) @Access("farmer")
  async ready(@Asking() me: Person, @Param("id") id: string) { await this.orders.ready(me.id, idOf(id)); }

  @Post("parts/:id/collect") @HttpCode(204) @Access("farmer")
  collect(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    const { code } = z.strictObject({ code: z.string().regex(/^\d{6}$/) }).parse(body);
    return this.orders.collect(me.id, idOf(id), code);
  }

  @Post("parts/:id/cancel") @HttpCode(204) @Access("customer", "farmer")
  cancel(@Asking() me: Person, @Param("id") id: string) { return this.orders.cancel(me, idOf(id)); }

  @Post("parts/:id/report") @HttpCode(204) @Access("customer")
  report(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    return this.orders.report(me.id, idOf(id), z.strictObject({ reason: words(500) }).parse(body).reason);
  }

  @Get("disputes") @Access("staff")
  disputes(@Asking() me: Person) { return this.orders.disputes(me.id); }

  @Post("disputes/:id/decide") @HttpCode(204) @Access("staff")
  decide(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    const { outcome, reason } = z.strictObject({
      outcome: z.enum(["refund_buyer", "pay_seller"]), reason: words(500),
    }).parse(body);
    return this.orders.decide(me.id, idOf(id), outcome, reason);
  }

  @Get("money") @Access("staff")
  money(@Asking() me: Person) { return this.payments.check(me.id); }

  @Get("my/payouts") @Access("farmer")
  payouts(@Asking() me: Person) { return this.orders.payouts(me.id); }

  @Get("notices") @Access("customer", "farmer", "staff")
  notices(@Asking() me: Person) { return this.orders.notices(me.id); }
}

@Controller("api")
export class ProviderRoutes {
  constructor(
    @Inject(CONFIG) private readonly config: Config, @Inject(Payments) private readonly payments: Payments,
    @Inject(PretendProvider) private readonly provider: PretendProvider,
  ) {}

  /** The provider tells us something. Its signature stands in for a session. */
  @Post("payment-messages") @HttpCode(200) @Access("everybody")
  async message(@Req() request: RawBodyRequest<Request>, @Headers("x-provider-signature") signature: string): Promise<object> {
    if (!request.rawBody || !signatureIsRight(this.config.providerSecret, request.rawBody, signature)) {
      throw new AppError("signature_wrong", 401);
    }
    const message = Message.parse(JSON.parse(request.rawBody.toString("utf8")));
    const owner = await this.payments.receive(message);
    // Saved, so the provider may be answered. The worker finishes what fails here.
    if (this.config.workSeconds > 0) {
      void this.payments.finishMessage(owner, message.eventId).catch((error) =>
        console.error("Payment message waits for the worker:", error instanceof Error ? error.message : error));
    }
    return {};
  }

  // The pretend company's own pages. Whoever has the long id may open one.

  @Get("pretend-provider/payments/:id") @Access("everybody")
  show(@Param("id") id: string) { return this.provider.show(idOf(id)); }

  @Post("pretend-provider/payments/:id") @HttpCode(200) @Access("everybody")
  finish(@Param("id") id: string, @Body() body: unknown) {
    return this.provider.finish(idOf(id), z.strictObject({ how: z.enum(HOWS) }).parse(body).how);
  }
}
