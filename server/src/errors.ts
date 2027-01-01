import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import type { Request, Response } from "express";
import { ZodError } from "zod";
import { databaseIsAway } from "./db.js";
import { log } from "./log.js";

/** Something the person can be told. The pages have a sentence for each code. */
export class AppError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }
}
export const notFound = () => new AppError("not_found", 404);

@Catch()
export class ErrorAnswers implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const { code, status } = known(error);
    if (status >= 500) log("error", "request_failed", { request: http.getRequest<Request>().id, error });
    if (status === 503) http.getResponse<Response>().set("Retry-After", "5");
    http.getResponse<Response>().status(status).json({ code });
  }
}

function known(error: unknown): { code: string; status: number } {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) return { code: "not_understood", status: 400 };
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return { code: status === 404 ? "not_found" : "not_understood", status };
  }
  if (databaseIsAway(error)) return { code: "try_later", status: 503 };
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) return { code: "not_understood", status };
  return { code: "went_wrong", status: 500 };
}
