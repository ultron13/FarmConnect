// One line of JSON for each event, for a person or a log collector to search.
// Never a name, address, code, cookie or amount: ids only.

declare module "express-serve-static-core" {
  interface Request { id: string }
}

export function log(level: "info" | "warn" | "error", event: string, details: Record<string, unknown> = {}): void {
  const { error, ...rest } = details;
  const line = JSON.stringify({
    at: new Date().toISOString(), level, event, ...rest,
    ...(error !== undefined && { error: error instanceof Error ? error.stack ?? error.message : String(error) }),
  });
  if (level === "info") console.log(line); else console.error(line);
}
