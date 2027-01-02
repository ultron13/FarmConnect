import { randomBytes } from "node:crypto";
import pg from "pg";
import { rolesFor, type Passwords, type Roles } from "../server/src/migrate.js";

export const SECRET = "only-for-tests-only-for-tests-only-for-tests";
const ADMIN = process.env.TEST_DATABASE_ADMIN_URL;
if (!ADMIN) throw new Error("TEST_DATABASE_ADMIN_URL is missing: a PostgreSQL that tests may make databases in.");

export interface TestDatabase { adminUrl: string; appUrl: string; workerUrl: string; roles: Roles; passwords: Passwords; drop(): Promise<void> }

/** A database and roles of its own, so that tests cannot touch anything else. */
export async function database(): Promise<TestDatabase> {
  const name = `fctest_${randomBytes(6).toString("hex")}`;
  const roles = rolesFor(name);
  const [app, worker] = [randomBytes(12).toString("hex"), randomBytes(12).toString("hex")];
  const admin = async (...statements: string[]) => {
    const client = new pg.Client({ connectionString: ADMIN });
    await client.connect();
    try { for (const statement of statements) await client.query(statement); } finally { await client.end(); }
  };
  await admin(`CREATE DATABASE ${name}`);
  const adminUrl = Object.assign(new URL(ADMIN!), { pathname: `/${name}` });
  const signIn = (username: string, password: string) => Object.assign(new URL(adminUrl), { username, password }).href;
  return {
    adminUrl: adminUrl.href, appUrl: signIn(roles.app, app!), workerUrl: signIn(roles.worker, worker!), roles,
    passwords: { app: app!, worker: worker! },
    drop: () => admin(`DROP DATABASE ${name} WITH (FORCE)`, ...Object.values(roles).map((role) => `DROP ROLE IF EXISTS ${role}`)),
  };
}

/** What both the tests and the browser tests start the server with. */
export const settings = (made: TestDatabase, change: Record<string, string> = {}): Record<string, string> => ({
  DATABASE_URL: made.appUrl, WORKER_DATABASE_URL: made.workerUrl, PRETEND_PROVIDER_SECRET: SECRET, PORT: "0",
  LOG_REQUESTS: "0", REQUESTS_PER_MINUTE: "1000000", CANCEL_LIMIT: "1000000", UNPAID_LIMIT: "1000000", ...change,
});
