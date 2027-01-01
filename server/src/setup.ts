// Prepares the demo's database: node dist/server/src/setup.js
import { migrate, rolesFor } from "./migrate.js";
import { seed } from "./seed.js";

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appUrl = process.env.DATABASE_URL;
if (!adminUrl || !appUrl) throw new Error("DATABASE_ADMIN_URL and DATABASE_URL are needed. See .env.example.");
if (process.env.NODE_ENV === "production") throw new Error("This mock is not for production.");
const { username, password } = new URL(appUrl);
if (!username.endsWith("_app")) throw new Error("The user in DATABASE_URL must end in _app.");
await migrate(adminUrl, rolesFor(username.slice(0, -4)), decodeURIComponent(password));
await seed(adminUrl);
console.log("Database ready");
