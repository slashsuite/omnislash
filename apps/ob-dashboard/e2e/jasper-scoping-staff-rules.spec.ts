import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["test", "live"]) {
  for (const expired of [false, true]) {
    test(workspace + (expired ? " confirms both expired copies" : " approves non-use and a dated policy"), async ({ page, context }, info) => {
      const width = info.project.name === "phone" ? 390 : 1440;
      await page.setViewportSize({ width, height: 844 });
      const { id, pm, io } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, expired ? "expired-sample" : "staff-rules", workspace],
        { env: cliEnv(), encoding: "utf8" })) as { id: string; pm: string; io: string };
      const visit = async (value: string, search = "") => {
        await context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
        await openPage(page, "/projects/releases/" + id + "/scoping" + search);
      };
      const check = page.getByRole("listitem").filter({ hasText: "Staff rules" });
      const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const checks = () => page.getByRole("tab", { name: "Checks", exact: true }).click();
      const rule = page.getByRole("article", { name: "SR-4" });
      const approve = async () => {
        await visit(io, "?section=staff");
        await click("Approve SR-4");
        await expect(rule.getByText("Approved", { exact: true })).toBeVisible();
      };
      await visit(pm);
      await check.getByRole("button", { name: /Record the staff rule evidence/ }).click();
      await page.getByRole("radio", { name: "Not used" }).check();
      await click("Save SR-4");
      await expect(rule).toContainText("Waiting for IO");
      await approve();
      if (expired) {
        await click("Confirm deletion of copy 1");
        await expect(page.getByText("Copy 1 confirmed")).toBeVisible();
        await checks();
        await expect(check).toContainText("Pending");
        await page.getByRole("tab", { name: "Staff rules" }).click();
        await click("Confirm deletion of copy 2");
        await expect(page.getByText("Deletion confirmed", { exact: true })).toBeVisible();
      }
      await expectNoSideScroll(page, width);
      await checks();
      await expect(check).toContainText("Pass");
      await page.reload();
      await expect(check).toContainText("Pass");
      if (expired) return;
      await visit(pm, "?section=staff");
      await page.getByRole("radio", { name: "Used", exact: true }).check();
      for (const name of ["Purpose", "Reason", "Readers", "Notice", "Access", "Correction", "Restriction"])
        await page.getByRole("textbox", { name, exact: true }).fill(name + " for dispatch");
      await expectNoSideScroll(page, width);
      await click("Save SR-4");
      await expect(rule).toContainText("Next: the PM sets the application end date.");
      await page.getByLabel("Application end date", { exact: true }).fill("2099-12-31");
      await page.getByRole("checkbox", { name: /only once/ }).check();
      await click("Set end date");
      await expect(rule).toContainText("Waiting for IO");
      await checks();
      await expect(check).toContainText("Pending");
      await approve();
      await checks();
      await expect(check).toContainText("Pass");
    });
  }
}
