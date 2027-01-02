import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, UNCONFIGURED_PORT, UNCONFIGURED_URL } from "./e2e/world.ts";



export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  retries: 0,

  workers: 1,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: BASE_URL, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", testIgnore: "focus.spec.ts", use: { ...devices["iPhone 15"], browserName: "chromium" } },
  ],

  webServer: [{
    command: "bun run build && bun e2e/serve.ts",
    url: BASE_URL,
    reuseExistingServer: false,
    env: {
      OMNISLASH_FOCUS_EMAIL: "staff@example.test",
      OMNISLASH_FOCUS_HANDLE: "staff",
      OMNISLASH_FOCUS_TIME_ZONE: "UTC",
    },
  }, {
    command: "bun e2e/serve.ts",
    url: UNCONFIGURED_URL,
    reuseExistingServer: false,
    env: {
      OB_DASHBOARD_E2E_PORT: String(UNCONFIGURED_PORT),
      OMNISLASH_FOCUS_EMAIL: "",
      OMNISLASH_FOCUS_HANDLE: "",
      OMNISLASH_FOCUS_TIME_ZONE: "",
    },
  }],
});
