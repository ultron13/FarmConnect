import pg from "pg";

// Cents fit: a number is exact to 90 trillion rand. Anything larger is refused.
pg.types.setTypeParser(pg.types.builtins.INT8, (text) => {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error("number too large");
  return value;
});
pg.types.setTypeParser(pg.types.builtins.DATE, (text) => text);

export type Row = Record<string, any>;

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
    this.pool = new pg.Pool({ connectionString: url, max: 10, options: "-c search_path=farmconnect" });
    this.pool.on("error", (error) => console.error("Database connection lost:", error.message));
  }

  /** Runs everything in one transaction, as one person. The policies see who. */
  async as<T>(personId: string | null, work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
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
      client.release(broken);
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
