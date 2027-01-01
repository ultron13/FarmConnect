// Starts the whole demo: npm run demo
// Writes .env the first time, starts the database, builds, and runs.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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
  // A stored database keeps the password of the .env that made it.
  if (spawnSync("docker", ["volume", "inspect", "farmconnect-demo_data"], { stdio: "ignore" }).status === 0) {
    fail("There is no .env, but the demo's database from before is still stored, and its password was in that file.\n" +
      "Put the old .env back. Or begin again with an empty demo:\n" +
      "  docker rm --force $(docker ps --all --quiet --filter volume=farmconnect-demo_data); docker volume rm farmconnect-demo_data");
  }
  const [admin, app, worker, provider] = [0, 1, 2, 3].map(() => randomBytes(24).toString("hex"));
  const text = readFileSync(".env.example", "utf8")
    .replace("DATABASE_PASSWORD=", `DATABASE_PASSWORD=${admin}`)
    .replace("postgres:PASSWORD@", `postgres:${admin}@`)
    .replace("farmconnect_app:ANOTHER@", `farmconnect_app:${app}@`)
    .replace("farmconnect_worker:A_THIRD@", `farmconnect_worker:${worker}@`)
    .replace("PRETEND_PROVIDER_SECRET=", `PRETEND_PROVIDER_SECRET=${provider}`);
  writeFileSync(".env", text, { mode: 0o600 });
  console.log("Made .env, with new passwords for this computer only.");
}
process.loadEnvFile(".env");

// A .env from before the jobs had a user of their own.
if (!process.env.WORKER_DATABASE_URL && process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  url.username = url.username.replace(/_app$/, "_worker");
  url.password = randomBytes(24).toString("hex");
  appendFileSync(".env", `\n# Added by npm run demo: the user that does the jobs.\nWORKER_DATABASE_URL=${url.href}\n`);
  process.env.WORKER_DATABASE_URL = url.href;
}
if (process.env.OWN_DATABASE !== "1") {
  const port = process.env.DATABASE_PORT || "5433";
  for (const name of ["DATABASE_ADMIN_URL", "DATABASE_URL", "WORKER_DATABASE_URL"]) {
    if (new URL(process.env[name]).port !== port) fail(`In .env, DATABASE_PORT is ${port}, and ${name} has another port. Make them the same.`);
  }
}

// Somebody with a PostgreSQL of their own puts OWN_DATABASE=1 in .env.
if (process.env.OWN_DATABASE !== "1") {
  run("docker", ["compose", "up", "--detach", "--wait"],
    "The database did not start. Is Docker installed and running?\nOr use your own PostgreSQL 16 or later: see docs/mock.md.");
}
run("npm", ["run", "build"]);
run("node", ["dist/server/src/setup.js"]);

// Keeps the server running: after a crash it starts again, as a server would be
// kept in real use. Not when it cannot start at all, or falls over every time.
let child, stopping = false, started = false;
const crashes = [];
function serve() {
  child = spawn("node", ["dist/server/src/main.js"], { stdio: ["inherit", "inherit", "inherit", "ipc"] });
  child.on("message", (message) => { started ||= message === "started"; });
  child.on("exit", (code) => {
    if (stopping || code === 0) process.exit(code ?? 0);
    const now = Date.now();
    crashes.push(now);
    const recent = crashes.filter((at) => now - at < 60_000).length;
    if (!started) fail("The server could not start. The reason is above.");
    if (recent >= 5) fail("The server stopped five times within a minute, so it is not started again. The reason is above.");
    console.error("The server stopped by itself. Starting it again.");
    setTimeout(serve, 1000);
  });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    if (!child.kill(signal)) process.exit(0);
  });
}
serve();
