import pg from "pg";
import { setTimeout as sleep } from "node:timers/promises";
import { log } from "./log.js";

// Cents fit: a number is exact to 90 trillion rand. Anything larger is refused.
pg.types.setTypeParser(pg.types.builtins.INT8, (text) => {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error("number too large");
  return value;
});
pg.types.setTypeParser(pg.types.builtins.DATE, (text) => text);

export type Row = Record<string, any>;

const AGAIN = new Set(["40P01", "40001"]); // deadlock, serialization
const TRIES = 4;

/** The database cannot be reached, is stopping, or is too busy to answer in time. */
export function databaseIsAway(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return (typeof code === "string" && /^(?:08...|57P0.|53...|55P03|57014|25P0[34]|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT)$/.test(code))
    || (typeof message === "string" && /Connection terminated|timeout exceeded when trying to connect|not queryable/i.test(message));
}

/** One open transaction, in which one person is asking. */
export class Tx {
  constructor(private readonly client: pg.PoolClient, readonly personId: string | null) {}

  async rows<T extends Row = Row>(sql: string, values: unknown[] = []): Promise<T[]> {
    return (await this.client.query<T>(sql, values)).rows;
  }
  async one<T extends Row = Row>(sql: string, values: unknown[] = []): Promise<T | undefined> {
    return (await this.rows<T>(sql, values))[0];
  }
}

export class Db {
  private readonly pool: pg.Pool;

  constructor(url: string) {
    this.pool = new pg.Pool({
      connectionString: url, max: 10, connectionTimeoutMillis: 5000,
      // Nobody waits for ever: not for a lock, an answer, or a forgotten transaction.
      options: "-c search_path=farmconnect -c lock_timeout=5s -c statement_timeout=15s -c idle_in_transaction_session_timeout=30s",
    });
    this.pool.on("error", (error) => log("warn", "database_connection_lost", { error }));
  }

  /**
   * Runs everything in one transaction, as one person. The policies see who.
   * `work` may run again after a deadlock, so it does nothing but database work.
   */
  async as<T>(personId: string | null, work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries++) {
      try {
        return await this.once(personId, work);
      } catch (error) {
        if (tries >= TRIES || !AGAIN.has((error as { code?: string }).code ?? "")) throw error;
        await sleep(Math.random() * 50 * tries);
      }
    }
  }

  private async once<T>(personId: string | null, work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    // A connection in use has no other listener, and Node would end the program.
    const lost = (error: Error): void => {
      broken = true;
      log("warn", "database_connection_lost", { error });
    };
    client.on("error", lost);
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.person_id', $1, true)", [personId ?? ""]);
      const result = await work(new Tx(client, personId));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { broken = true; });
      throw error;
    } finally {
      client.off("error", lost);
      client.release(broken);
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
