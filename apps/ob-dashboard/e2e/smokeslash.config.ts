import { defineConfig, devices } from "@playwright/test";
import { join } from "node:path";
import { BASE_URL, UNCONFIGURED_URL } from "./world.ts";

const root = process.env.OB_SMOKESLASH_ROOT;
if (!root || root !== process.env.TMPDIR || root !== process.env.HOME || !process.env.OB_DASHBOARD_E2E_PORT) {
  throw new Error("Use the smokeslash task");
}

export default defineConfig({
  testDir: ".",
  testMatch: "smokeslash.spec.ts",
  forbidOnly: true,
  retries: 0,
  workers: 1, // One SQLite store, reseeded per check.
  outputDir: join(root, "results"),
  reporter: [["./smokeslash.ts", { root }]],
  use: {
    baseURL: BASE_URL,
    serviceWorkers: "block",
    trace: "off", screenshot: "off", video: "off",
    // Chromium can follow redirects without another Playwright route callback.
    proxy: { server: UNCONFIGURED_URL, bypass: `<-loopback>;${new URL(BASE_URL).host}` },
    launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["iPhone 15"], browserName: "chromium" } },
  ],
  webServer: {
    cwd: "..",
    command: "bun --no-env-file run build && bun --no-env-file e2e/serve.ts",
    url: BASE_URL,
    reuseExistingServer: false,
    env: {
      OMNISLASH_FOCUS_EMAIL: "staff@example.test",
      OMNISLASH_FOCUS_HANDLE: "staff",
      OMNISLASH_FOCUS_TIME_ZONE: "UTC",
    },
  },
});
