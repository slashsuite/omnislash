import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

const path = "/projects/cli-sign-in";
const seed = (...args: string[]) => execFileSync("bun", [SEED_SCRIPT, ...args], {
  env: cliEnv(), encoding: "utf8",
}).trim();

for (const expired of [false, true]) {
  test(expired ? "a lost session explains how to sign in again" : "staff approve a terminal session", async ({ page, context }) => {
    const { code, device } = JSON.parse(seed("cli-start"));
    await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true, sameSite: "Lax" }]);
    await page.goto(path);
    await expect(page.getByText(/for 14 days, including decisions and signatures\./)).toBeVisible();
    await page.getByLabel("Code from ob signin").fill(" " + code + " ");
    if (expired) await context.clearCookies();
    const response = page.waitForResponse(r => r.url() === BASE_URL + path && r.request().method() === "POST");
    await page.getByRole("button", { name: "Approve sign-in" }).click();
    const result = await response;
    expect(result.status()).toBe(expired ? 401 : 200);
    expect(await result.request().headerValue("origin")).toBe(BASE_URL);
    expect(await result.request().headerValue("sec-fetch-site")).toBe("same-origin");
    await expect(page.getByText(expired ? "Sign in again" : "Approved. Return to your terminal.")).toBeVisible();
    expect(seed("cli-poll", device)).toBe(expired ? "pending" : "staff@example.test");
  });
}
