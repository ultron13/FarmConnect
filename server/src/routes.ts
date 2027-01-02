import {
  Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res, type RawBodyRequest,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { PROBLEM_ACTIONS, type Health, type Me, type Person } from "../../shared/api.js";
import { Access, Asking, CLOCK, CONFIG, COOKIE, hashOf, newToken, SESSION_HOURS, tokenOf } from "./access.js";
import type { Clock } from "./clock.js";
import type { Config } from "./config.js";
import { Db } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { log } from "./log.js";
import { Orders, type Which } from "./orders.js";
import { Payments } from "./payments.js";
import { HOWS, PretendProvider, signatureIsRight } from "./provider.js";
import { cursorOf } from "./store.js";
import { Worker } from "./worker.js";

// An unknown field is an error: nobody may think that a price or role they
// sent was taken.
// Nothing invisible, and something to read: a letter or a number.
// U+2800 is an empty Braille cell, and some letters are drawn as nothing too.
const words = (most: number) => z.string().trim().min(1).max(most)
  .regex(/^[^\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]*$/u).regex(/[\p{L}\p{N}]/u);
/** What a person tells us may have several lines. */
const story = z.string().trim().min(1).max(500).regex(/^(?:[^\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]|[\n\r\u200d\ufe0f])*$/u).regex(/[\p{L}\p{N}]/u);
const day = z.iso.date();
const Product = z.strictObject({
  name: words(80), category: z.enum(["vegetables", "fruit", "hen_eggs"]), unit: words(40),
  priceCents: z.int().min(100).max(10_000_000), available: z.int().min(0).max(100_000),
  harvestedOn: day, sellUntil: day,
});
const Stock = z.strictObject({
  version: z.int().min(1), available: z.int().min(0).max(100_000), reason: words(200),
});
const Items = z.array(z.strictObject({ productId: z.uuid(), quantity: z.int().min(1).max(1000) })).min(1).max(50);
const NewOrder = z.strictObject({
  items: Items,
  expectedTotalCents: z.int().positive(),
});
const Message = z.object({
  eventId: words(100), paymentId: z.uuid(), kind: z.enum(["paid", "failed", "reversed"]),
  amountCents: z.int(), currency: z.string().max(10),
});

const idOf = (text: string): string => {
  const id = z.uuid().safeParse(text);
  if (!id.success) throw notFound();
  return id.data;
};
const whichOf = (text: string | undefined): Which => z.enum(["open", "done"]).default("open").parse(text);
const lineOf = (text: string | undefined): number | null =>
  text === undefined ? null : z.coerce.number().int().positive().parse(text);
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

  /** The process answers. Says nothing about the rest. */
  @Get("health/live") @Access("everybody")
  live(): object { return {}; }

  /** The database answers, and the waiting work is being done. 503 if not. */
  @Get("health/ready") @Access("everybody")
  async ready(@Res({ passthrough: true }) response: Response): Promise<Health> {
    const database = await this.db.as(null, (tx) => tx.one("SELECT 1")).then(() => true, () => false);
    const health = { database, jobs: this.worker.isWell() };
    if (!health.database || !health.jobs) response.status(503);
    return health;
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
  products(@Query("after") after?: string) { return this.orders.forSale(cursorOf(after)); }

  @Get("my/products") @Access("farmer")
  mine(@Asking() me: Person, @Query("after") after?: string) { return this.orders.mine(me.id, cursorOf(after)); }

  @Post("my/products") @Access("farmer")
  list(@Asking() me: Person, @Headers("idempotency-key") key: string, @Body() body: unknown) {
    return this.orders.list(me.id, keyOf(key), Product.parse(body));
  }

  @Post("my/products/:id/stock") @HttpCode(200) @Access("farmer")
  stock(@Asking() me: Person, @Param("id") id: string, @Headers("idempotency-key") key: string, @Body() body: unknown) {
    return this.orders.correctStock(me.id, idOf(id), keyOf(key), Stock.parse(body));
  }

  @Post("my/products/:id/listing") @HttpCode(200) @Access("farmer")
  listing(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    return this.orders.setListed(me.id, idOf(id), z.strictObject({ listed: z.boolean() }).parse(body).listed);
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
  all(@Asking() me: Person, @Query("show") show?: string, @Query("after") after?: string) {
    return this.orders.orders(me.id, whichOf(show), cursorOf(after));
  }

  @Get("orders/:id") @Access("customer")
  order(@Asking() me: Person, @Param("id") id: string) { return this.orders.order(me.id, idOf(id)); }

  @Post("orders/:id/pay") @HttpCode(200) @Access("customer")
  pay(@Asking() me: Person, @Param("id") id: string) { return this.payments.start(me.id, idOf(id)); }

  @Get("parts") @Access("farmer")
  parts(@Asking() me: Person, @Query("show") show?: string, @Query("after") after?: string) {
    return this.orders.partsForSeller(me.id, whichOf(show), cursorOf(after));
  }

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
    return this.orders.report(me.id, idOf(id), z.strictObject({ reason: story }).parse(body).reason);
  }

  @Post("parts/:id/answer") @HttpCode(204) @Access("farmer")
  answer(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    return this.orders.answer(me.id, idOf(id), z.strictObject({ answer: story }).parse(body).answer);
  }

  @Get("disputes") @Access("staff")
  disputes(@Asking() me: Person, @Query("show") show?: string, @Query("after") after?: string) {
    return this.orders.disputes(me.id, whichOf(show), cursorOf(after));
  }

  @Post("disputes/:id/decide") @HttpCode(204) @Access("staff")
  decide(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    const { outcome, reason } = z.strictObject({
      outcome: z.enum(["refund_buyer", "pay_seller"]), reason: story,
    }).parse(body);
    return this.orders.decide(me.id, idOf(id), outcome, reason);
  }

  @Get("money") @Access("staff")
  money(@Asking() me: Person) { return this.payments.check(me.id); }

  /** Compares with the provider now, and not only once a day. */
  @Post("money/check") @HttpCode(200) @Access("staff")
  async checkNow(@Asking() me: Person) {
    await this.payments.reconcile();
    return this.payments.check(me.id);
  }

  @Get("money/entries") @Access("staff")
  entries(@Asking() me: Person, @Query("after") after?: string) { return this.payments.entries(me.id, lineOf(after)); }

  @Get("problems") @Access("staff")
  problems(@Asking() me: Person) { return this.payments.problems(me.id); }

  @Post("problems/:id") @HttpCode(204) @Access("staff")
  settle(@Asking() me: Person, @Param("id") id: string, @Body() body: unknown) {
    const { action, reason } = z.strictObject({ action: z.enum(PROBLEM_ACTIONS), reason: story }).parse(body);
    return this.payments.settle(me.id, ["seen", "explained", "compare"].includes(action) ? id : idOf(id), action, reason);
  }

  @Get("audit") @Access("staff")
  audit(@Asking() me: Person, @Query("after") after?: string) { return this.orders.auditTrail(me.id, lineOf(after)); }

  @Get("my/payouts") @Access("farmer")
  payouts(@Asking() me: Person, @Query("after") after?: string) { return this.orders.payouts(me.id, cursorOf(after)); }

  @Get("notices") @Access("customer", "farmer", "staff")
  notices(@Asking() me: Person, @Query("after") after?: string) { return this.orders.notices(me.id, lineOf(after)); }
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
        log("warn", "message_waits_for_jobs", { id: message.eventId, error }));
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
