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
import { AppError } from "./errors.js";
import { audit } from "./store.js";

export const COOKIE = "farmconnect_demo";
export const SESSION_HOURS = 12;
export const CLOCK = Symbol("clock");

const ACCESS = "access";
/** Every route says who may call it. One that does not is closed to everybody. */
export const Access = (...who: [Role, ...Role[]] | ["everybody"]) => SetMetadata(ACCESS, who);

type Asked = Request & { person?: Person };
/** The person from the session. Never from anything else in the request. */
export const Asking = createParamDecorator((_: unknown, context: ExecutionContext) =>
  context.switchToHttp().getRequest<Asked>().person);

export const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");
export const newToken = (): string => randomBytes(32).toString("base64url");
export const tokenOf = (request: Request): string | undefined => parseCookie(request.headers.cookie ?? "")[COOKIE];

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Db) private readonly db: Db, @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const who = this.reflector.get<string[] | undefined>(ACCESS, context.getHandler());
    if (who?.includes("everybody")) return true;
    const request = context.switchToHttp().getRequest<Asked>();
    const token = tokenOf(request);
    const person = token && await this.db.as(null, (tx) =>
      tx.one<Person>("SELECT * FROM session_person($1)", [hashOf(token)]));
    if (!person) throw new AppError("sign_in_first", 401);
    if (!who?.includes(person.role)) {
      await this.db.as(person.id, (tx) => audit(tx, "role_refused", context.getHandler().name, this.clock.now()));
      throw new AppError("not_allowed", 403);
    }
    request.person = person;
    return true;
  }
}
