import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

for (const [workspace, key] of [["Live", "PRJ-14"], ["Test", "TEST-1"]] as const) {
  test(`${workspace} activity survives reload and returns to Overview`, async ({ page, context }, info) => {
    const phone = info.project.name === "phone";
    const width = phone ? 390 : 1440;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
    const base = `/projects/releases/${key}/R1`;
    await openPage(page, base);
    const tabs = page.getByRole("navigation", { name: "Release pages" });
    const activity = tabs.getByRole("link", { name: "Activity" });
    await activity.click();
    await expect(page).toHaveURL(base + "/activity");
    await expect(page.getByText("Package frozen")).toBeVisible();
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    await expect(page.getByText("Package frozen")).toBeVisible();
    await expect(activity).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link")).toHaveText(["Overview", "Intake", "Current process", "Scoping", "Scoped gate", "Activity"]);
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    for (const tab of await tabs.getByRole("link").all()) await expect(tab).toBeInViewport({ ratio: 1 });
    if (phone) {
      const tops = await tabs.getByRole("link").evaluateAll(links => links.map(link => link.getBoundingClientRect().top));
      expect(tops).toEqual([tops[0], tops[0], tops[0], tops[3], tops[3], tops[3]]);
      expect(tops[3]).toBeGreaterThan(tops[0]!);
    }
    await expectNoSideScroll(page, width);
    await page.screenshot({
      path: join(tmpdir(), "activity-shots", `${workspace.toLowerCase()}-${width}.png`), fullPage: true, scale: "css",
    });
    await page.getByRole("link", { name: "Back to Overview" }).click();
    await expect(page).toHaveURL(base);
    await expect(page.getByRole("heading", { name: "Waiting on" })).toBeVisible();
  });
}
