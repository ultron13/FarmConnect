// Prepares the demo's database: node dist/server/src/setup.js
import { readConfig } from "./config.js";
import { migrate, rolesFor } from "./migrate.js";
import { seed } from "./seed.js";
import { saveSettings } from "./settings.js";

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appUrl = process.env.DATABASE_URL;
const workerUrl = process.env.WORKER_DATABASE_URL;
if (!adminUrl || !appUrl || !workerUrl) {
  throw new Error("DATABASE_ADMIN_URL, DATABASE_URL and WORKER_DATABASE_URL are needed. See .env.example.");
}
if (process.env.NODE_ENV === "production") throw new Error("This mock is not for production.");
const [app, worker] = [new URL(appUrl), new URL(workerUrl)];
const prefix = app.username.replace(/_app$/, "");
if (app.username !== `${prefix}_app` || worker.username !== `${prefix}_worker`) {
  throw new Error("The users in DATABASE_URL and WORKER_DATABASE_URL must be the same name with _app and _worker.");
}
await migrate(adminUrl, rolesFor(prefix), { app: decodeURIComponent(app.password), worker: decodeURIComponent(worker.password) });
await seed(adminUrl);
await saveSettings(adminUrl, readConfig(process.env));
console.log("Database ready");
