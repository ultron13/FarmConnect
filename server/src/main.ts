import { fileURLToPath } from "node:url";
import { start } from "./app.js";
import { readConfig } from "./config.js";

const running = await start(readConfig(process.env), fileURLToPath(new URL("../../client", import.meta.url)));
console.log(`FarmConnect demo: ${running.url}  (pretend payments, invented people)`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void running.stop().then(() => process.exit(0)));
}
