import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { openPage, pagesNav } from "./nav.ts";
import { allowed } from "./smokeslash.ts";
import { BASE_URL, cliEnv, PORT, SEED_SCRIPT } from "./world.ts";

const root = process.env.OB_SMOKESLASH_ROOT;
if (root && root === process.env.TMPDIR && root === process.env.HOME) {
  test.beforeEach(async ({ context, baseURL }, info) => {
    expect(baseURL).toBe(BASE_URL);
    // A different listener can claim the port while Vite builds. Check before seeding or sending cookies.
    const marker = await fetch(BASE_URL + "/smokeslash.txt", { redirect: "error" });
    expect(marker.status).toBe(200);
    expect(await marker.text()).toBe(readFileSync(new URL("../public/smokeslash.txt", import.meta.url), "utf8"));
    await context.route("**/*", route => {
      const local = allowed(route.request().url(), PORT);
      expect.soft(local, "unexpected_origin").toBe(true);
      return local ? route.continue() : route.abort();
    });
    await context.routeWebSocket("**/*", socket => {
      const local = allowed(socket.url(), PORT);
      expect.soft(local, "unexpected_origin").toBe(true);
      if (local) socket.connectToServer();
      else void socket.close();
    });
    const empty = info.title === "focus" && process.env.OB_SMOKESLASH_EMPTY;
    execFileSync("bun", ["--no-env-file", SEED_SCRIPT, "day-focus", empty ? "clear" : "seed"],
      { env: cliEnv(), stdio: "ignore" });
    const token = info.title === "wrong-viewer" ? "colleague-token" : "intake-token";
    await context.addCookies([{ name: "jasper_session", value: token, url: BASE_URL, httpOnly: true }]);
  });

  test("focus", async ({ page }) => {
    await openPage(page, "/focus");
    await expect(page.getByRole("heading", { name: "Today’s Focus", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Verify the dispatch handoff" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Focus section counts" }).getByRole("link"))
      .toHaveText(["15 Up next", "3 In progress", "2 Awaiting review", "2 Completed today"]);
  });

  test("queue", async ({ page }, info) => {
    await openPage(page, "/focus");
    await (await pagesNav(page, info)).getByRole("link", { name: "Queue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Queue", exact: true })).toBeVisible();
    await expect(page.getByText("Reconcile the handoff export", { exact: true })).toBeVisible();
  });

  test("wrong-viewer", async ({ page }, info) => {
    const response = await page.goto("/focus");
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    await expect(page.getByText("Focus account unavailable")).toBeVisible();
    const plan = /Verify the dispatch handoff|Reconcile the handoff export|Prepare the audit sample|Check manifest|shipment (open|in_progress|ready|done)/;
    expect(await response!.text()).not.toMatch(plan);
    expect(await page.evaluate(() => document.body.textContent)).not.toMatch(plan);
    await expect(page.getByRole("navigation", { name: "Focus section counts" })).toHaveCount(0);
    await expect((await pagesNav(page, info)).getByRole("button", {
      name: "Account Colleague colleague@example.test", exact: true,
    })).toBeVisible();
  });
}
