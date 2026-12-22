import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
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
    await expect(page.getByText(`Signed in as manager (${pm}@example.test)`)).toHaveCount(1);
    await expect(page.getByText("Role: Project Manager")).toHaveCount(1);
    await expect(page.getByRole("main").getByText(`Signed in as manager (${pm}@example.test)`).and(page.locator(":not(aside *)"))).toHaveCount(0);
    await expect(page.getByRole("main").getByText("Role: Project Manager").and(page.locator(":not(aside *)"))).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Review and record project overlap." })).toHaveAttribute("href", `/projects/releases/${intake}/intake`);
    await expect(page.getByRole("link", { name: "Define the measures and their units." })).toHaveAttribute("href", `/projects/releases/${id}/scoping`);
    await capture("assigned");
    await signIn(viewer);
    await page.reload();
    await expect(page.getByText(`Signed in as viewer (${viewer}@example.test)`)).toHaveCount(1);
    await expect(page.getByRole("main").getByText(`Signed in as viewer (${viewer}@example.test)`).and(page.locator(":not(aside *)"))).toHaveCount(0);
    await expect(page.getByRole("main").getByText("No open checks assigned to you.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Active projects" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Active releases" }).getByRole("row").nth(1)).toBeVisible();
    await capture("empty");
  });
}
