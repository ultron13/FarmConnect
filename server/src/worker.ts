import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { log } from "./log.js";
import { move } from "./parts.js";
import type { Payments } from "./payments.js";
import { atDeadline } from "./states.js";
import { partById, remind } from "./store.js";

const RECONCILE_HOURS = 24;
/** While something is unexplained, farmers wait, so look again sooner. */
const RECONCILE_AGAIN_HOURS = 1;
const SLOWEST_RETRY_MINUTES = 60;

/**
 * Does what waits: messages, late payments, deadlines, refunds, payouts and the
 * daily comparison. Anything here may run twice or stop halfway.
 */
export class Worker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  /** When the waiting work was last read and gone through. */
  lastRun: Date | null = null;

  constructor(
    private readonly jobs: Db, private readonly clock: Clock,
    private readonly config: Config, private readonly payments: Payments,
  ) {}

  start(): void {
    if (this.config.workSeconds === 0) return;
    this.timer = setInterval(() => {
      this.running ??= this.work()
        .catch((error) => log("error", "work_not_read", { error }))
        .finally(() => { this.running = undefined; });
    }, this.config.workSeconds * 1000);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** False when nobody did the waiting work for a while: orders do not end. */
  isWell(): boolean {
    if (this.config.workSeconds === 0) return true;
    return this.lastRun !== null && Date.now() - this.lastRun.getTime() < (this.config.workSeconds + 60) * 1000;
  }

  /** Goes on until nothing is left that can be done now. */
  async work(): Promise<void> {
    await this.reconcileIfDue();
    for (;;) {
      const todo = await this.jobs.as(null, (tx) => tx.rows("SELECT * FROM work_to_do($1)", [this.clock.now()]));
      if (todo.length === 0) break;
      for (const { kind, id, person_id } of todo) {
        try {
          await this.one(kind, id, person_id);
          await this.jobs.as(null, (tx) => tx.rows("DELETE FROM work_retries WHERE kind = $1 AND id = $2", [kind, id]));
        } catch (error) {
          await this.putOff(kind, id, error);
        }
      }
    }
    this.lastRun = new Date();
  }

  /** One that fails goes to the back, and must not hold up the others. */
  private async putOff(kind: string, id: string, error: unknown): Promise<void> {
    const row = await this.jobs.as(null, (tx) => tx.one(
      `INSERT INTO work_retries (kind, id, tries, next_at) VALUES ($1, $2, 1, $3)
       ON CONFLICT (kind, id) DO UPDATE SET tries = work_retries.tries + 1,
         next_at = $3 + make_interval(mins => least(power(2, least(work_retries.tries, 10))::int, $4) - 1)
       RETURNING tries`, [kind, id, later(this.clock.now(), 1 / 60), SLOWEST_RETRY_MINUTES]));
    log("warn", "work_failed", { kind, id, tries: row!.tries, error });
  }

  private async reconcileIfDue(): Promise<void> {
    const last = await this.jobs.as(null, (tx) =>
      tx.one("SELECT created_at, differences FROM reconciliations ORDER BY id DESC LIMIT 1"));
    const hours = last?.differences.length ? RECONCILE_AGAIN_HOURS : RECONCILE_HOURS;
    if (last && later(last.created_at, hours) > this.clock.now()) return;
    await this.payments.reconcile().catch((error) => log("warn", "reconcile_failed", { error }));
  }

  private one(kind: string, id: string, personId: string): Promise<void> {
    switch (kind) {
      case "message": return this.payments.finishMessage(personId, id);
      case "payment": return this.payments.askAbout(personId, id);
      case "held": return this.payments.endHoldByItself(personId, id);
      case "refund": return this.payments.sendRefund(personId, id);
      case "payout": return this.payments.sendPayout(personId, id);
      case "part": return this.deadline(personId, id);
      default: throw new Error(`unknown work: ${kind}`);
    }
  }

  private async deadline(buyerId: string, id: string): Promise<void> {
    const seen = await this.jobs.as(buyerId, (tx) => partById(tx, id));
    if (seen?.state === "awaiting_payment" && seen.deadline_at) {
      // Perhaps they paid and we were not told. Without an answer the order
      // gets some extra time, and then it ends.
      try {
        await this.payments.askAboutOrder(buyerId, seen.order_id);
      } catch (error) {
        if (later(seen.deadline_at, this.config.payGraceMinutes / 60) > this.clock.now()) throw error;
      }
    }
    await this.jobs.as(buyerId, async (tx) => {
      const now = this.clock.now();
      const part = await partById(tx, id, true);
      if (!part?.deadline_at) return;

      // A buyer always gets the reminder, and then the full time to come.
      const ready = part.state === "ready";
      if (part.remind_at && part.remind_at <= now && (ready || part.deadline_at > now)) {
        await tx.rows("UPDATE order_parts SET remind_at = NULL, reminded_at = $2, deadline_at = $3 WHERE id = $1",
          [id, now, ready ? later(now, this.config.noShowHours) : part.deadline_at]);
        const tell = { paid: ["seller"], accepted: ["buyer", "seller"], ready: ["buyer"], disputed: ["seller"] }[part.state as string] ?? [];
        for (const who of tell) {
          await remind(tx, who === "buyer" ? part.buyer_id : part.seller_id, id, `reminder_${part.state}.${who}`, now);
        }
        return;
      }
      if (part.deadline_at > now) return;
      const name = atDeadline(part.state, part.handover_at !== null);
      if (!name) return;
      await move(tx, id, name, "system");
      if (part.state === "disputed") {
        await tx.rows("UPDATE disputes SET outcome = $2, decided_at = $3 WHERE part_id = $1",
          [id, name === "decided_for_buyer" ? "refund_buyer" : "pay_seller", now]);
      }
    });
    // Close the payment page too. If that fails, the jobs ask again in a minute.
    if (seen?.state === "awaiting_payment") {
      await this.payments.askAboutOrder(buyerId, seen.order_id).catch((error) => log("warn", "payment_not_closed", { id: seen.order_id, error }));
    }
  }
}
