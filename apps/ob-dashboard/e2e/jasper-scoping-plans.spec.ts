import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff can read both plans after the PM saves them`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "plans", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string; viewer: string; owner: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.pm);
    await openPage(page, `/projects/releases/${fixture.id}/scoping`);
    const check = page.getByRole("listitem").filter({ hasText: "Fallback and incident plans" });
    await expect(check).toContainText("Pending");
    await page.getByRole("tab", { name: "Plans" }).click();
    const fallback = page.getByRole("region", { name: "Fallback plan" });
    const incident = page.getByRole("region", { name: "Incident response" });
    for (const [section, values] of [
      [fallback, { "Fallback action": "Switch to paper", Level: "Warehouse", "After step three": "Reconcile counts",
        "Fallback owner email": fixture.owner }],
      [incident, { "Responsible party": "Stock control", "Information officer": "Duty officer",
        "Deputy information officer": "Duty deputy", Operator: "Warehouse lead", Containment: "Disconnect scanners",
        "Preserve evidence": "Retain logs", "Route to information officer": "Call duty officer",
        "Notice decision": "Review impact" }],
    ] as const) {
      await section.getByRole("button", { name: "Add" }).click();
      for (const [label, value] of Object.entries(values)) await section.getByLabel(label, { exact: true }).fill(value);
      await section.getByRole("button", { name: "Save" }).click();
      await expect(section.getByText("Revision 1")).toBeVisible();
    }
    for (const role of ["pm", "viewer"]) {
      if (role === "viewer") await signIn(fixture.viewer);
      await page.reload();
      await expect(page.locator("html[data-hydrated]")).toBeAttached();
      await page.getByRole("tab", { name: "Checks" }).click();
      await expect(check).toBeVisible();
      await expect(check).toContainText("Pass");
      await page.getByRole("tab", { name: "Plans" }).click();
      await expect(page.getByRole("tabpanel", { name: "Plans" })).toBeVisible();
      await expect(fallback).toContainText("Switch to paper");
      await expect(incident).toContainText("Disconnect scanners");
      for (const section of [fallback, incident])
        await expect(section.getByRole("button", { name: "Edit" })).toHaveCount(role === "pm" ? 1 : 0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "scoping-plan-shots", `${workspace}-${viewport}-${role}.png`) });
    }
  });
}
