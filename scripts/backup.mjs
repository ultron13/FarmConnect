// npm run backup: saves the demo's database, and proves that it can be restored.
// It restores the copy into a database of its own and counts both.

import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import { admin, counted, named, tool } from "./database.mjs";

const database = admin.pathname.slice(1);
const file = `backups/farmconnect-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`;
const unproved = `${file}.unproved`;
const trial = `farmconnect_trial_${randomBytes(4).toString("hex")}`;
mkdirSync("backups", { recursive: true, mode: 0o700 });

const client = new pg.Client({ connectionString: admin.href });
await client.connect();
// One that was interrupted leaves its trial behind. Nobody is in it any more.
const { rows: left } = await client.query(
  `SELECT datname AS name FROM pg_database d WHERE datname ~ '^farmconnect_trial_[0-9a-f]{8}$'
     AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = d.datname)`);
for (const { name } of left) await client.query(`DROP DATABASE IF EXISTS ${name}`);
try {
  // One moment in time for the copy and for the count, while people go on.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows: [{ id }] } = await client.query("SELECT pg_export_snapshot() AS id");
  await tool("pg_dump", ["--format=custom", `--snapshot=${id}`, "--exclude-table-data=farmconnect.sessions"], database,
  { output: createWriteStream(unproved, { mode: 0o600 }) });
  const before = await counted(client);
  await client.query("COMMIT");
  if (!before["farmconnect.people"]) throw new Error("There is nothing to save.");

  await client.query(`CREATE DATABASE ${trial}`);
  const copy = new pg.Client({ connectionString: named(trial) });
  try {
    await tool("pg_restore", ["--exit-on-error", "--single-transaction", `--dbname=${trial}`], trial, { input: createReadStream(unproved) });
    await copy.connect();
    const after = await counted(copy);
    if (!isDeepStrictEqual(before, after)) throw new Error("The restored copy is not the same.");
  } finally {
    await copy.end();
    await client.query(`DROP DATABASE ${trial} WITH (FORCE)`);
  }
  renameSync(unproved, file);
  console.log(`Saved and restored as a trial: ${file}`);
} catch (error) {
  rmSync(unproved, { force: true });
  console.error(`No backup was made. ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
