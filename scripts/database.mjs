// What backup and restore share: the settings, and PostgreSQL's own tools.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));
if (existsSync(".env")) process.loadEnvFile(".env");
if (!process.env.DATABASE_ADMIN_URL) throw new Error("DATABASE_ADMIN_URL is missing. Run npm run demo once.");
export const admin = new URL(process.env.DATABASE_ADMIN_URL);

export const named = (database) => Object.assign(new URL(admin), { pathname: `/${database}` }).href;

/** Runs pg_dump or pg_restore, inside the demo's container unless the database is your own. */
export async function tool(name, args, database, { input, output } = {}) {
  const own = process.env.OWN_DATABASE === "1";
  const signIn = { PGUSER: decodeURIComponent(admin.username), PGPASSWORD: decodeURIComponent(admin.password), PGDATABASE: database };
  const child = own
    ? spawn(name, args, { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...signIn, PGHOST: admin.hostname, PGPORT: admin.port || "5432" } })
    // The password is in the environment, and never in a list of commands.
    : spawn("docker", ["compose", "exec", "-T", ...Object.keys(signIn).flatMap((key) => ["-e", key]), "database", name, ...args],
      { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...signIn } });
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${name} stopped with ${code}.`))));
  });
  const streams = [ended, output ? pipeline(child.stdout, output) : child.stdout.resume()];
  if (input) streams.push(pipeline(input, child.stdin)); else child.stdin.end();
  await Promise.all(streams);
}

/** How many rows every table has, and what the ledger adds up to. */
export async function counted(client) {
  const { rows: tables } = await client.query(
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
     WHERE schemaname IN ('farmconnect', 'pretend_provider') AND tablename <> 'sessions' ORDER BY 1`);
  const found = {};
  for (const { name } of tables) found[name] = Number((await client.query(`SELECT count(*) AS n FROM ${name}`)).rows[0].n);
  const { rows } = await client.query("SELECT account, sum(amount_cents)::text AS cents FROM farmconnect.ledger_lines GROUP BY account ORDER BY account");
  for (const { account, cents } of rows) found[`ledger ${account}`] = cents;
  return found;
}
