import {
  createParamDecorator, Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { parseCookie } from "cookie";
import { createHash, randomBytes } from "node:crypto";
import type { Request } from "express";
import type { Person, Role } from "../../shared/api.js";
import type { Clock } from "./clock.js";
import { Db } from "./db.js";
import type { Config } from "./config.js";
import { AppError } from "./errors.js";
import { audit } from "./store.js";

export const COOKIE = "farmconnect_demo";
export const SESSION_HOURS = 12;
export const CLOCK = Symbol("clock");

const ACCESS = "access";
/** Every route says who may call it. One that does not is closed to everybody. */
export const Access = (...who: [Role, ...Role[]] | ["everybody"]) => SetMetadata(ACCESS, who);

export const CONFIG = Symbol("config");

export type Asked = Request & { person?: Person };

/** So many requests in a minute for each person, or for each stranger's address. */
export class Limits {
  private minute = 0;
  private counts = new Map<string, number>();

  constructor(private readonly most: number) {}

  take(who: string): void {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.counts = new Map(); }
    const count = (this.counts.get(who) ?? 0) + 1;
    this.counts.set(who, count);
    if (count > this.most) throw new AppError("too_many", 429);
  }
}
/** The person from the session. Never from anything else in the request. */
export const Asking = createParamDecorator((_: unknown, context: ExecutionContext) =>
  context.switchToHttp().getRequest<Asked>().person);

export const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");
export const newToken = (): string => randomBytes(32).toString("base64url");
export const tokenOf = (request: Request): string | undefined => parseCookie(request.headers.cookie ?? "")[COOKIE];

@Injectable()
export class AccessGuard implements CanActivate {
  private readonly limits: Limits;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Db) private readonly db: Db, @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) config: Config,
  ) {
    this.limits = new Limits(config.requestsPerMinute);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const who = this.reflector.get<string[] | undefined>(ACCESS, context.getHandler());
    const request = context.switchToHttp().getRequest<Asked>();
    // For each route apart, so that nobody can crowd out the payment messages.
    const stranger = `${request.socket.remoteAddress} ${context.getHandler().name}`;
    if (who?.includes("everybody")) {
      this.limits.take(stranger);
      return true;
    }
    const token = tokenOf(request);
    const person = token && await this.db.as(null, (tx) =>
      tx.one<Person>("SELECT * FROM session_person($1)", [hashOf(token)]));
    if (!person) {
      this.limits.take(stranger);
      throw new AppError("sign_in_first", 401);
    }
    this.limits.take(person.id);
    if (!who?.includes(person.role)) {
      await this.db.as(person.id, (tx) => audit(tx, "role_refused", context.getHandler().name, this.clock.now()));
      throw new AppError("not_allowed", 403);
    }
    request.person = person;
    return true;
  }
}
