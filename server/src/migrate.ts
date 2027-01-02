import { readFileSync } from "node:fs";
import pg from "pg";

// Add the next beside them. Never edit one that somebody may have run, unless it
// could not finish for them: then they have not run it.
export const STEPS = ["001_first_journey", "002_enterprise_rules", "003_second_audit"];

export interface Roles { owner: string; functions: string; app: string; worker: string }
export interface Passwords { app: string; worker: string }
export const rolesFor = (prefix: string): Roles =>
  ({ owner: `${prefix}_owner`, functions: `${prefix}_functions`, app: `${prefix}_app`, worker: `${prefix}_worker` });

const quoted = pg.escapeIdentifier;

function sql(step: string, way: "up" | "down", roles: Roles): string {
  const path = new URL(`../migrations/${step}.${way}.sql`, sourceFolder());
  return readFileSync(path, "utf8").replace(/\{\{(owner|functions|app|worker)(:text)?\}\}/g,
    (_, role: keyof Roles, text?: string) => (text ? roles[role] : quoted(roles[role])));
}
// The same files whether this runs from server/src or from dist/server/src.
const sourceFolder = (): string => import.meta.url.replace("/dist/server/src/", "/server/src/");

/** Makes the roles if needed, and brings the database up to date. */
export async function migrate(adminUrl: string, roles: Roles, passwords: Passwords, steps = STEPS): Promise<void> {
  if (!Object.values(roles).every((name) => /^[a-z][a-z0-9_]*$/.test(name))) throw new Error("A role's name may hold only a to z, 0 to 9 and _.");
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query("SET lock_timeout = '5s'");
    for (const role of Object.values(roles)) {
      const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      if (!rowCount) await client.query(`CREATE ROLE ${quoted(role)} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    }
    for (const role of ["app", "worker"] as const) {
      await client.query(`ALTER ROLE ${quoted(roles[role])} LOGIN PASSWORD ${pg.escapeLiteral(passwords[role])}`);
    }
    const { rows: [database] } = await client.query("SELECT current_database() AS name");
    await client.query(`GRANT CREATE ON DATABASE ${quoted(database.name)} TO ${quoted(roles.owner)}`);

    await client.query("CREATE TABLE IF NOT EXISTS public.migrations (step text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())");
    const { rows: done } = await client.query<{ step: string }>("SELECT step FROM public.migrations");
    const unknown = done.map((row) => row.step).filter((step) => !STEPS.includes(step));
    if (unknown.length) throw new Error(`This database was used by a newer version (${unknown.join(", ")}). Use that version.`);
    for (const step of steps) {
      await client.query("BEGIN");
      await client.query("LOCK TABLE public.migrations IN EXCLUSIVE MODE");
      const { rowCount } = await client.query("SELECT 1 FROM public.migrations WHERE step = $1", [step]);
      if (!rowCount) {
        await client.query(sql(step, "up", roles));
        await client.query("INSERT INTO public.migrations (step) VALUES ($1)", [step]);
      }
      await client.query("COMMIT");
    }
  } finally {
    await client.end();
  }
}

/** Takes the last step back. In the mock that empties it. */
export async function migrateDown(adminUrl: string, roles: Roles): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows: [last] } = await client.query("SELECT step FROM public.migrations ORDER BY step DESC LIMIT 1");
    if (!last) return;
    await client.query("BEGIN");
    await client.query(sql(last.step, "down", roles));
    await client.query("DELETE FROM public.migrations WHERE step = $1", [last.step]);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}
