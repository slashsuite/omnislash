import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff can read the saved cost after reload`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "cost", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; architect: string; viewer: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.architect);
    await openPage(page, `/projects/releases/${fixture.id}/scoping`);
    const check = page.getByRole("listitem").filter({ hasText: "Cost estimate" });
    await expect(check).toContainText("Pending");
    await page.getByRole("tab", { name: "Cost estimate" }).click();
    const section = page.getByRole("region", { name: "Cost estimate" });
    await section.getByRole("button", { name: "Add" }).click();
    await section.getByLabel("Estimated cost including currency and period").fill("ZAR 500 per month");
    await section.getByRole("button", { name: "Save" }).click();
    await expect(section.getByText("Revision 1")).toBeVisible();
    await page.getByRole("tab", { name: "Checks" }).click();
    await expect(check).toBeVisible();
    await expect(check).toContainText("Pass");
    for (const role of ["architect", "viewer"]) {
      if (role === "viewer") await signIn(fixture.viewer);
      await page.reload();
      await expect(page.locator("html[data-hydrated]")).toBeAttached();
      await page.getByRole("tab", { name: "Checks" }).click();
      await expect(check).toBeVisible();
      await expect(check).toContainText("Pass");
      await page.getByRole("tab", { name: "Cost estimate" }).click();
      await expect(page.getByRole("tabpanel", { name: "Cost estimate" })).toBeVisible();
      await expect(section).toContainText("ZAR 500 per month");
      await expect(section.getByRole("button", { name: "Edit" })).toHaveCount(role === "architect" ? 1 : 0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "scoping-cost-shots", `${workspace}-${viewport}-${role}.png`) });
    }
  });
}
