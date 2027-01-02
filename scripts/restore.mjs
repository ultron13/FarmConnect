// npm run restore -- backups/NAME.dump: puts a backup back, all of it or nothing.
// Whatever the demo's database holds now is replaced. Stop the demo first.
// A backup from an older version may be put back: the demo then brings it up to date.

import { createReadStream, createWriteStream, existsSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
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

// Read to its end before anything is removed: a damaged file must change nothing.
const script = `${file}.sql`;
async function* removedAndMadeAgain() {
  // Newer tables too, which an older backup does not know.
  yield "SET client_min_messages = warning;\nDROP SCHEMA IF EXISTS farmconnect, pretend_provider CASCADE;\nDROP TABLE IF EXISTS public.migrations;\n";
  yield* createReadStream(script);
}
try {
  await tool("pg_restore", ["--file=-"], database, { input: createReadStream(file), output: createWriteStream(script, { mode: 0o600 }) });
  await tool("psql", ["--no-psqlrc", "--quiet", "--single-transaction", "--set=ON_ERROR_STOP=1", "--set=VERBOSITY=terse"], database,
    { input: Readable.from(removedAndMadeAgain()) });
  console.log("Restored. Start the demo again with npm run demo: it also brings an older backup up to date.");
} catch (error) {
  console.error(`Nothing was changed. ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(script, { force: true });
}
