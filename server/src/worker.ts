import { later, type Clock } from "./clock.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { move } from "./parts.js";
import type { Payments } from "./payments.js";
import { atDeadline } from "./states.js";
import { notify, partById } from "./store.js";

/**
 * Does what waits: messages, late payments, deadlines, refunds and payouts.
 * Anything here may run twice or stop halfway.
 */
export class Worker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly db: Db, private readonly clock: Clock,
    private readonly config: Config, private readonly payments: Payments,
  ) {}

  start(): void {
    if (this.config.workSeconds === 0) return;
    this.timer = setInterval(() => {
      this.running ??= this.work()
        .catch((error) => console.error("The waiting work could not be read:", error))
        .finally(() => { this.running = undefined; });
    }, this.config.workSeconds * 1000);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** Goes on until nothing is left that can be done now. */
  async work(): Promise<void> {
    const failed = new Set<string>();
    for (;;) {
      const found = await this.db.as(null, (tx) => tx.rows("SELECT * FROM work_to_do($1)", [this.clock.now()]));
      const todo = found.filter((item) => !failed.has(item.kind + item.id));
      if (todo.length === 0) return;
      for (const { kind, id, person_id } of todo) {
        try {
          await this.one(kind, id, person_id);
        } catch (error) {
          // One that fails must not stop the others. It is tried again next time.
          failed.add(kind + id);
          console.error(`Work failed: ${kind} ${id}:`, error instanceof Error ? error.message : error);
        }
      }
    }
  }

  private one(kind: string, id: string, personId: string): Promise<void> {
    switch (kind) {
      case "message": return this.payments.finishMessage(personId, id);
      case "payment": return this.payments.askAbout(personId, id);
      case "refund": return this.payments.sendRefund(personId, id);
      case "payout": return this.payments.sendPayout(personId, id);
      case "part": return this.deadline(personId, id);
      default: throw new Error(`unknown work: ${kind}`);
    }
  }

  private deadline(buyerId: string, id: string): Promise<void> {
    return this.db.as(buyerId, async (tx) => {
      const now = this.clock.now();
      const part = await partById(tx, id, true);
      if (!part?.deadline_at) return;

      // A buyer always gets the reminder, and then the full time to come.
      const ready = part.state === "ready";
      if (part.remind_at && part.remind_at <= now && (ready || part.deadline_at > now)) {
        await tx.rows("UPDATE order_parts SET remind_at = NULL, reminded_at = $2, deadline_at = $3 WHERE id = $1",
          [id, now, ready ? later(now, this.config.noShowHours) : part.deadline_at]);
        if (part.state !== "paid") await notify(tx, part.buyer_id, id, `reminder_${part.state}.buyer`, now);
        if (!ready) await notify(tx, part.seller_id, id, `reminder_${part.state}.seller`, now);
        return;
      }
      if (part.deadline_at > now) return;
      const name = atDeadline(part.state, part.handover_at !== null);
      if (!name) return;
      await move(tx, this.config, now, id, name, "system");
      if (part.state === "disputed") {
        await tx.rows("UPDATE disputes SET outcome = $2, decided_at = $3 WHERE part_id = $1",
          [id, name === "decided_for_buyer" ? "refund_buyer" : "pay_seller", now]);
      }
    });
  }
}
