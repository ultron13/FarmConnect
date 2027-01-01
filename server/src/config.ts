export interface Config {
  databaseUrl: string;
  port: number;
  /** Shared with the payment provider, to sign its messages. */
  providerSecret: string;
  /** In hundredths of a percent: 1000 is 10%. */
  commissionBasisPoints: number;
  payMinutes: number;
  acceptHours: number;
  readyHours: number;
  collectHours: number;
  noShowHours: number;
  reportHours: number;
  disputeHours: number;
  /** Seconds between two looks at the waiting work. 0: only when asked. */
  workSeconds: number;
}

/** Reads the settings, and refuses to start where a mock must not run. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  if (env.NODE_ENV === "production") {
    throw new Error("This is a mock: payments, SMS and ID checks are pretend. It does not run in production.");
  }
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing. See .env.example.`);
    return value;
  };
  const number = (name: string, otherwise: number, least = 1): number => {
    const value = env[name] === undefined || env[name] === "" ? otherwise : Number(env[name]);
    if (!Number.isSafeInteger(value) || value < least) {
      throw new Error(`${name} must be a whole number, ${least} or more.`);
    }
    return value;
  };
  const providerSecret = need("PRETEND_PROVIDER_SECRET");
  if (providerSecret.length < 32) throw new Error("PRETEND_PROVIDER_SECRET must be 32 characters or more.");
  const commissionBasisPoints = number("COMMISSION_BASIS_POINTS", 1000, 0);
  if (commissionBasisPoints >= 10000) throw new Error("COMMISSION_BASIS_POINTS must be below 10000.");
  return {
    databaseUrl: need("DATABASE_URL"),
    port: number("PORT", 3000, 0),
    providerSecret,
    commissionBasisPoints,
    payMinutes: number("PAY_MINUTES", 15),
    acceptHours: number("ACCEPT_HOURS", 24),
    readyHours: number("READY_HOURS", 48),
    collectHours: number("COLLECT_HOURS", 24),
    noShowHours: number("NO_SHOW_HOURS", 24),
    reportHours: number("REPORT_HOURS", 24),
    disputeHours: number("DISPUTE_HOURS", 7 * 24),
    workSeconds: number("WORK_SECONDS", 2, 0),
  };
}
