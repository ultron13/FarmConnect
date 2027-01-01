import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/browser",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { channel: "chrome", viewport: { width: 360, height: 740 }, screenshot: "only-on-failure", trace: "retain-on-failure" },
});
