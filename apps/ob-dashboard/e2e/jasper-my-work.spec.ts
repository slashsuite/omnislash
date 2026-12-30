import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage, pagesNav } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff see their assigned checks or an empty queue`, async ({ page, context }, info) => {
    const { id, intake, pm, viewer } = JSON.parse(
      execFileSync("bun", [SEED_SCRIPT, "my-work", workspace], { env: cliEnv(), encoding: "utf8" }),
    );
    const phone = info.project.name === "phone";
    const width = phone ? 390 : 1440;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    const capture = async (state: string) => {
      await expectNoSideScroll(page, width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(tmpdir(), "my-work-shots", `${workspace}-${info.project.name}-${state}.png`),
        fullPage: true, scale: "css",
      });
    };
    const path = workspace === "live" ? "/projects/my-work" : "/projects/test/my-work";
    await signIn(pm);
    await openPage(page, path);
    const menu = await pagesNav(page, info);
    await menu.getByRole("button", { name: new RegExp("^Account .*" + pm + "@example") }).click();
    await expect(menu.getByText("Role: Project Manager")).toBeVisible();
    await menu.getByRole("button", { name: "Close account" }).click();
    if (phone) await page.keyboard.press("Escape");
    await expect(page.getByRole("main").getByText(`${pm}@example.test`)).toHaveCount(0);
    await expect(page.getByRole("main").getByText("Role: Project Manager")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Review and record project overlap." })).toHaveAttribute("href", `/projects/releases/${intake}/intake`);
    await expect(page.getByRole("link", { name: "Define the measures and their units." })).toHaveAttribute("href", `/projects/releases/${id}/scoping`);
    await capture("assigned");
    await page.getByRole("link", { name: "Record the discovery budget." }).click();
    await page.getByRole("navigation", { name: "Release pages" }).getByRole("link", { name: "Overview" }).click();
    const budget = page.getByRole("region", { name: "Open checks" })
      .getByRole("listitem").filter({ hasText: "Record the discovery budget." });
    await expect(budget.getByText(/^PM · /)).toBeVisible();
    await budget.getByRole("link", { name: "Record the discovery budget." }).click();
    await expect(page.getByText("No sponsor yet", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reject" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send back" })).toHaveCount(0);
    const start = page.getByRole("button", { name: "Start discovery" });
    await expect(start).toBeDisabled();
    await page.getByLabel("Discovery budget", { exact: true }).fill("Two days");
    await page.getByRole("button", { name: "Save budget" }).click();
    await expect(page.getByText("Discovery budget · Two days")).toBeVisible();
    await expect(start).toBeDisabled();
    await page.getByLabel("Check date", { exact: true }).fill("2026-12-01");
    await page.getByLabel("Due date", { exact: true }).fill("2026-12-15");
    await page.getByRole("button", { name: "Record overlap check" }).click();
    await expect(start).toBeEnabled();
    await start.click();
    await expect(start).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(/Stage 2 of 7/)).toBeVisible();
    await openPage(page, path);
    await signIn(viewer);
    await page.reload();
    await pagesNav(page, info);
    await expect(menu.getByRole("button", { name: new RegExp("^Account .*" + viewer + "@example") })).toBeVisible();
    if (phone) await page.keyboard.press("Escape");
    await expect(page.getByRole("main").getByText(`${viewer}@example.test`)).toHaveCount(0);
    await expect(page.getByRole("main").getByText("No open checks assigned to you.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Active projects" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Active releases" }).getByRole("row").nth(1)).toBeVisible();
    await capture("empty");
  });
}
