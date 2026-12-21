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
  test(`${workspace} overview links to failed checks and back to the release`, async ({ page, context }, info) => {
    const phone = info.project.name === "phone";
    const width = phone ? 390 : 1440;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
    const base = `/projects/releases/${key}/R1`;
    await openPage(page, base);
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    const tabs = page.getByRole("navigation", { name: "Release pages" });
    const overview = tabs.getByRole("link", { name: "Overview" });
    await expect(overview).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link")).toHaveText(["Overview", "Intake", "Current process", "Scoping", "Scoped gate", "Activity"]);
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    for (const tab of await tabs.getByRole("link").all()) await expect(tab).toBeInViewport({ ratio: 1 });
    await expectNoSideScroll(page, width);
    await page.screenshot({
      path: join(tmpdir(), "overview-shots", `${workspace.toLowerCase()}-${width}.png`), fullPage: true, scale: "css",
    });
    for (const [area, action] of [["intake", "Complete the missing request."], ["scoping", "Record the cost estimate."]] as const) {
      const link = page.getByRole("link", { name: new RegExp(action) });
      const target = await link.getAttribute("href");
      expect(target).toContain(base + "/" + area + "#action-");
      await link.click();
      await expect(page).toHaveURL(target!);
      const failed = page.getByText(action, { exact: true });
      await expect(failed).toBeInViewport();
      expect(await failed.evaluate(el => el.parentElement?.id)).toBe(new URL(page.url()).hash.slice(1));
      await overview.click();
      await expect(page).toHaveURL(base);
      await expect(page.getByRole("heading", { name: "Waiting on" })).toBeVisible();
    }
    const menu = page.getByRole("complementary", { name: "Menu" });
    if (phone) await menu.getByText("Menu: Projects").click();
    await expect(menu.getByRole("link", { name: workspace, exact: true })).toHaveAttribute("aria-current", "true");
    const projects = menu.getByRole("link", { name: "Projects", exact: true });
    await expect(projects).toHaveAttribute("aria-current", "page");
    await projects.click();
    await expect(page).toHaveURL(workspace === "Test" ? "/projects/test" : "/projects");
  });
}
