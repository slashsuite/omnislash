import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff can read the saved rollout conditions after reload`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "conditions", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; doc: string; pm: string; viewer: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.pm);
    await openPage(page, `/projects/releases/${fixture.id}/scoping`);
    const check = page.getByRole("listitem").filter({ hasText: "Step conditions" });
    await expect(check).toContainText("Not recorded");
    await page.getByRole("tab", { name: "Rollout conditions" }).click();
    const section = page.getByRole("region", { name: "Rollout conditions" });
    await section.getByRole("button", { name: "Edit" }).click();
    async function expand() {
      for (const step of [0, 1, 2, 3]) await section.getByText(new RegExp("^Step " + step + " ·")).click();
      for (const rule of ["Isolate fake fixtures", "Name the testers", "Obtain IO approval", "Refuse real uploads",
        "Pass pilot acceptance", "Link fallback rehearsal", "Pass the pilot access", "no open harm report before pilot",
        "Pass acceptance checks for all users", "Complete seven days", "Pass pre-cutover", "Pass the access rule for all users",
        "Confirm step 2", "Pass retirement reconciliation", "no open harm report before retirement"])
        await expect(section.getByRole("group", { name: rule })).toBeVisible();
      await expect(section.getByText("Document " + fixture.doc + " · version 1 · Must exist before real access")).toBeVisible();
      await expect(section.getByText("notice", { exact: true })).toBeVisible();
    }
    await expand();
    await expectNoSideScroll(page, page.viewportSize()!.width);
    for (const field of await section.getByRole("textbox").all()) await field.fill("Pilot plan");
    await section.getByRole("button", { name: "Save" }).click();
    await expect(section.getByText("Revision 1")).toBeVisible();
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
      await page.getByRole("tab", { name: "Rollout conditions" }).click();
      await expect(page.getByRole("tabpanel", { name: "Rollout conditions" })).toBeVisible();
      await expand();
      await expect(section.getByText("Pilot plan", { exact: true })).toHaveCount(64);
      await expect(section.getByRole("button", { name: "Edit" })).toHaveCount(role === "pm" ? 1 : 0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "scoping-condition-shots", `${workspace}-${viewport}-${role}.png`) });
    }
  });
}
