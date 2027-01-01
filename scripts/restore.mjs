// npm run restore -- backups/NAME.dump: puts a backup back, all of it or nothing.
// Whatever the demo's database holds now is replaced. Stop the demo first.

import { createReadStream, existsSync } from "node:fs";
import pg from "pg";
import { admin, tool } from "./database.mjs";

const file = process.argv[2];
const stop = (message) => { console.error(message); process.exit(1); };
if (!file || !existsSync(file)) stop("Which backup? For example: npm run restore -- backups/NAME.dump");

const database = admin.pathname.slice(1);
const users = [process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL].map((url) => new URL(url).username);
const client = new pg.Client({ connectionString: admin.href });
await client.connect();
try {
  const { rowCount } = await client.query("SELECT 1 FROM pg_stat_activity WHERE usename = ANY($1)", [users]);
  if (rowCount) stop("The demo is still running. Stop it first. Nothing was changed.");
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = ANY($1)", [users]);
  if (rows.length < 2) stop("This database has never run the demo. Run npm run demo once, stop it, and restore again.");
} finally {
  await client.end();
}
await tool("pg_restore", ["--clean", "--if-exists", "--exit-on-error", "--single-transaction", `--dbname=${database}`], database,
  { input: createReadStream(file) }).then(
  () => console.log("Restored. Start the demo again with npm run demo: it also brings an older backup up to date."),
  (error) => stop(`Nothing was changed. ${error.message}`));
