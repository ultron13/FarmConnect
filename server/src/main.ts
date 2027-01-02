import { fileURLToPath } from "node:url";
import { start } from "./app.js";
import { readConfig } from "./config.js";
import { log } from "./log.js";

// What nobody foresaw leaves the program in an unknown state. End it, and let
// whatever started it start it again: scripts/demo.mjs does.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error) => {
    log("error", event, { error });
    process.exit(1);
  });
}

const running = await start(readConfig(process.env), fileURLToPath(new URL("../../client", import.meta.url)));
console.log(`FarmConnect demo: ${running.url}  (pretend payments, invented people)`);
// Whoever keeps it running may start it again from now on.
process.send?.("started");

let stopping = false;
const stop = (): void => {
  if (stopping) return;
  stopping = true;
  // Finish what was begun, and not longer than ten seconds.
  setTimeout(() => process.exit(1), 10_000).unref();
  void running.stop().then(() => process.exit(0));
};
// Whoever keeps it running is gone, so nobody could stop or restart this one.
process.on("disconnect", stop);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, stop);
}
