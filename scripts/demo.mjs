// Starts the whole demo: npm run demo
// Writes .env the first time, starts the database, builds, and runs.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const run = (command, args, help) => {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (error || status !== 0) fail(help ?? `Stopped: ${command} ${args.join(" ")}`);
};

if (Number(process.versions.node.split(".")[0]) < 24) fail(`Node 24 or later is needed. This is ${process.version}.`);
if (!existsSync("node_modules")) run("npm", ["ci"]);

if (!existsSync(".env")) {
  const [admin, app, provider] = [0, 1, 2].map(() => randomBytes(24).toString("hex"));
  const text = readFileSync(".env.example", "utf8")
    .replace("DATABASE_PASSWORD=", `DATABASE_PASSWORD=${admin}`)
    .replace("postgres:PASSWORD@", `postgres:${admin}@`)
    .replace("farmconnect_app:ANOTHER@", `farmconnect_app:${app}@`)
    .replace("PRETEND_PROVIDER_SECRET=", `PRETEND_PROVIDER_SECRET=${provider}`);
  writeFileSync(".env", text, { mode: 0o600 });
  console.log("Made .env, with new passwords for this computer only.");
}
process.loadEnvFile(".env");

// Somebody with a PostgreSQL of their own puts OWN_DATABASE=1 in .env.
if (process.env.OWN_DATABASE !== "1") {
  run("docker", ["compose", "up", "--detach", "--wait"],
    "The database did not start. Is Docker installed and running?\nOr use your own PostgreSQL 16 or later: see docs/mock.md.");
}
run("npm", ["run", "build"]);
run("node", ["dist/server/src/setup.js"]);
run("node", ["dist/server/src/main.js"]);
