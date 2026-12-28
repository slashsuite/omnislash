import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} PM records a manual overlap review and staff see it after reload`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "overlap", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string; viewer: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.pm);
    await openPage(page, `/projects/releases/${fixture.id}/scoping`);
    const check = page.getByRole("listitem").filter({ hasText: "PM overlap" });
    await expect(check).toContainText("Pending");
    await page.getByRole("tab", { name: "PM overlap" }).click();
    const section = page.getByRole("region", { name: "PM overlap" });
    await section.getByRole("checkbox", { name: /manually reviewed/ }).check();
    await section.getByLabel("Next review due").fill("2099-01-01");
    await section.getByRole("button", { name: "Record review" }).click();
    await expect(section.getByText(/Due 2099-01-01/)).toBeVisible();
    await page.getByRole("tab", { name: "Checks" }).click();
    await expect(check).toBeVisible();
    await expect(check).toContainText("Pass");
    for (const role of ["pm", "viewer"]) {
      if (role === "viewer") await signIn(fixture.viewer);
      await page.reload();
      await expect(page.locator("html[data-hydrated]")).toBeAttached();
      await page.getByRole("tab", { name: "Checks" }).click();
      await expect(check).toBeVisible();
      await expect(check).toContainText("Pass");
      await page.getByRole("tab", { name: "PM overlap" }).click();
      await expect(page.getByRole("tabpanel", { name: "PM overlap" })).toBeVisible();
      await expect(section).toContainText("Due 2099-01-01");
      await expect(section.getByRole("button", { name: "Record review" })).toHaveCount(role === "pm" ? 1 : 0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "scoping-overlap-shots", `${workspace}-${viewport}-${role}.png`) });
    }
  });
}
