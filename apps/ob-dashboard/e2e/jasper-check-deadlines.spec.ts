import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} PM schedules Intake and freeze checks and staff see the overdue total`, async ({ page, context }, info) => {
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "my-work", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; intake: string; pm: string; viewer: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    for (const area of ["intake", "scoping"]) {
      const base = "/projects/releases/" + (area === "intake" ? fixture.intake : fixture.id);
      const row = page.getByRole("listitem").filter({ has: page.getByText("PM overlap", { exact: true }) });
      const input = row.getByLabel("Due date for PM overlap");
      await signIn(fixture.pm);
      await openPage(page, base + "/" + area);
      if (area === "intake") {
        await expect(page.getByText("2 checks open: PM 2")).toBeVisible();
        await expect(page.getByText("Set due date")).toHaveCount(2);
      }
      await expect(input).toBeHidden();
      await row.getByText("Set due date").click();
      await input.fill("2000-02-29");
      const save = row.getByRole("button", { name: "Save", exact: true });
      await save.focus();
      await save.press("Enter");
      await expect(row.getByText("Overdue", { exact: true })).toBeVisible();
      await expect(input).toBeFocused();
      for (const role of ["pm", "viewer"] as const) {
        await signIn(fixture[role]);
        await openPage(page, base + "/" + area);
        await page.reload();
        await expect(row.getByText("Due 2000-02-29")).toBeVisible();
        await expect(row.getByText("Overdue", { exact: true })).toBeVisible();
        await expect(input).toHaveCount(role === "pm" ? 1 : 0);
        await expectNoSideScroll(page, width);
        const shot = join(tmpdir(), "check-deadline-shots", [workspace, width, area, role].join("-"));
        await page.screenshot({ fullPage: true, path: shot + ".png" });
        await openPage(page, base);
        await expect(page.getByText("Overdue checks 1", { exact: true })).toBeVisible();
        await expectNoSideScroll(page, width);
        await page.screenshot({ fullPage: true, path: shot + "-overview.png" });
      }
      await signIn(fixture.pm);
      await openPage(page, base + "/" + area);
      await row.getByText("Change due date").click();
      await row.getByRole("button", { name: "Clear", exact: true }).click();
      await expect(row.getByText("Set due date")).toBeVisible();
      await expect(input).toBeFocused();
      await page.reload();
      await expect(input).toHaveValue("");
      await signIn(fixture.viewer);
      await page.reload();
      await expect(row.getByText("No due date")).toBeVisible();
    }
  });
}
