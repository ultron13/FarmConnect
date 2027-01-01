import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // What the server logs about faults that a test makes on purpose is kept for failures.
    silent: "passed-only", include: ["tests/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
