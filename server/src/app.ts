import "reflect-metadata";
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import express, { type NextFunction, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { AccessGuard, CLOCK, CONFIG, type Asked } from "./access.js";
import { Clock } from "./clock.js";
import type { Config } from "./config.js";
import { Db, databaseIsAway } from "./db.js";
import { ErrorAnswers } from "./errors.js";
import { log } from "./log.js";
import { Orders } from "./orders.js";
import { Payments } from "./payments.js";
import { PretendProvider } from "./provider.js";
import { settingsMustAgree } from "./settings.js";
import { DemoRoutes, MarketRoutes, ProviderRoutes } from "./routes.js";
import { Worker } from "./worker.js";

export interface Running {
  url: string; app: NestExpressApplication; db: Db; jobs: Db; clock: Clock; worker: Worker;
  provider: PretendProvider; payments: Payments; orders: Orders; stop(): Promise<void>;
}

/** A number for each request, which the answer and every log line about it have. */
const logged = (on: boolean) => (request: Request, response: Response, next: NextFunction): void => {
  const began = performance.now();
  request.id = randomUUID();
  response.set("X-Request-Id", request.id);
  if (on) {
    response.on("finish", () => log("info", "request", {
      request: request.id, method: request.method, path: request.path, status: response.statusCode,
      ms: Math.round(performance.now() - began), person: (request as Asked).person?.id,
    }));
  }
  next();
};

/** Waits for a database that is still starting, and not for ever. */
async function whenDatabaseAnswers(work: () => Promise<void>): Promise<void> {
  for (let tries = 1; ; tries++) {
    try { return await work(); } catch (error) {
      if (tries >= 15 || !databaseIsAway(error)) throw error;
      log("warn", "waiting_for_database", { tries });
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

/** Only this computer may ask, by its own name, and only from our own pages. */
function onlyFromHere(request: Request, response: Response, next: NextFunction): void {
  const host = request.headers.host ?? "";
  const origin = request.headers.origin;
  const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host);
  if (!local || (origin !== undefined && origin !== `http://${host}`)) {
    response.status(403).json({ code: "not_allowed" });
    return;
  }
  response.set({
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
  });
  if (request.path.startsWith("/api/")) response.set("Cache-Control", "no-store");
  next();
}

export async function start(config: Config, pages?: string): Promise<Running> {
  const db = new Db(config.databaseUrl);
  const jobs = new Db(config.workerDatabaseUrl);
  const clock = new Clock(db);
  await whenDatabaseAnswers(() => clock.load());
  await settingsMustAgree(db, config);
  const provider = new PretendProvider(db, config.providerSecret);
  const payments = new Payments(db, jobs, clock, config, provider);
  const orders = new Orders(db, clock, config, payments);
  const worker = new Worker(jobs, clock, config, payments);

  @Module({
    controllers: [DemoRoutes, MarketRoutes, ProviderRoutes],
    providers: [
      { provide: Db, useValue: db }, { provide: CLOCK, useValue: clock }, { provide: CONFIG, useValue: config },
      { provide: Orders, useValue: orders }, { provide: Payments, useValue: payments },
      { provide: PretendProvider, useValue: provider }, { provide: Worker, useValue: worker },
      { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_FILTER, useClass: ErrorAnswers },
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger: ["error", "warn"] });
  app.disable("x-powered-by");
  app.use(logged(config.logRequests));
  app.use(onlyFromHere);
  if (pages && existsSync(pages)) {
    const index = (request: Request, response: Response, next: NextFunction): void => {
      if (request.method !== "GET" || request.path.startsWith("/api/")) return next();
      response.sendFile("index.html", { root: pages });
    };
    app.use(express.static(pages), index);
  }
  // Nothing outside this computer can reach the mock. There is no setting for it.
  await app.listen(config.port, "127.0.0.1");
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  provider.messagesUrl = `${url}/api/payment-messages`;
  worker.start();
  return {
    url, app, db, jobs, clock, worker, provider, payments, orders,
    async stop() { await worker.stop(); await app.close(); await Promise.all([db.close(), jobs.close()]); },
  };
}
