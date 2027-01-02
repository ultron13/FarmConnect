import pg from "pg";
import type { Config } from "./config.js";
import type { Db } from "./db.js";

/** What the database needs to set deadlines and check the commission. */
const inDatabase = (config: Config): Record<string, number> => ({
  commission_basis_points: config.commissionBasisPoints, pay_hours: config.payMinutes / 60,
  accept_hours: config.acceptHours, ready_hours: config.readyHours, collect_hours: config.collectHours,
  no_show_hours: config.noShowHours, report_hours: config.reportHours, dispute_hours: config.disputeHours,
});

/** Needs the administrator: nobody who answers people or does jobs may change a rule. */
export async function saveSettings(adminUrl: string, config: Config): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl, options: "-c search_path=farmconnect" });
  await client.connect();
  try {
    const settings = Object.entries(inDatabase(config));
    await client.query(`UPDATE settings SET ${settings.map(([name], n) => `${name} = $${n + 1}`).join(", ")}`,
      settings.map(([, value]) => value));
  } finally {
    await client.end();
  }
}

/** One place may not say 24 hours and the other 48. */
export async function settingsMustAgree(db: Db, config: Config): Promise<void> {
  const row = await db.as(null, (tx) => tx.one("SELECT * FROM settings"));
  const other = Object.entries(inDatabase(config)).filter(([name, value]) => Math.abs(Number(row![name]) - value) > 1e-9);
  if (other.length) {
    throw new Error(`The database has other settings than .env: ${other.map(([name]) => name).join(", ")}. npm run demo saves them.`);
  }
}
