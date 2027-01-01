import type { Db } from "./db.js";

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" });

/** The time for orders. The demo may skip ahead, and never back. */
export class Clock {
  private aheadSeconds = 0;

  constructor(private readonly db: Db) {}

  async load(): Promise<void> {
    const row = await this.db.as(null, (tx) => tx.one("SELECT ahead_seconds FROM demo_clock"));
    this.aheadSeconds = row!.ahead_seconds;
  }
  now(): Date {
    return new Date(Date.now() + this.aheadSeconds * 1000);
  }
  /** The date in South Africa, as 2027-01-31. */
  today(): string {
    return DAY.format(this.now());
  }
  async skip(hours: number): Promise<void> {
    const row = await this.db.as(null, (tx) =>
      tx.one("UPDATE demo_clock SET ahead_seconds = ahead_seconds + $1 RETURNING ahead_seconds", [Math.round(hours * 3600)]));
    this.aheadSeconds = row!.ahead_seconds;
  }
}

export const later = (from: Date, hours: number): Date => new Date(from.getTime() + hours * 3_600_000);
