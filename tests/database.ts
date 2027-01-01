import { randomBytes } from "node:crypto";
import pg from "pg";
import { rolesFor, type Roles } from "../server/src/migrate.js";

export const SECRET = "only-for-tests-only-for-tests-only-for-tests";
const ADMIN = process.env.TEST_DATABASE_ADMIN_URL;
if (!ADMIN) throw new Error("TEST_DATABASE_ADMIN_URL is missing: a PostgreSQL that tests may make databases in.");

export interface TestDatabase { adminUrl: string; appUrl: string; roles: Roles; password: string; drop(): Promise<void> }

/** A database and roles of its own, so that tests cannot touch anything else. */
export async function database(): Promise<TestDatabase> {
  const name = `fctest_${randomBytes(6).toString("hex")}`;
  const roles = rolesFor(name);
  const password = randomBytes(12).toString("hex");
  const admin = async (...statements: string[]) => {
    const client = new pg.Client({ connectionString: ADMIN });
    await client.connect();
    try { for (const statement of statements) await client.query(statement); } finally { await client.end(); }
  };
  await admin(`CREATE DATABASE ${name}`);
  const adminUrl = Object.assign(new URL(ADMIN!), { pathname: `/${name}` });
  const appUrl = Object.assign(new URL(adminUrl), { username: roles.app, password });
  return {
    adminUrl: adminUrl.href, appUrl: appUrl.href, roles, password,
    drop: () => admin(`DROP DATABASE ${name} WITH (FORCE)`, ...Object.values(roles).map((role) => `DROP ROLE IF EXISTS ${role}`)),
  };
}
