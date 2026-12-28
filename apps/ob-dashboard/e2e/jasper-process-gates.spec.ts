import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff read saved gates and only the PM can start a draft`, async ({ page, context }, info) => {
    const { recorded, empty, pm, viewer } = JSON.parse(
      execFileSync("bun", [SEED_SCRIPT, "process", workspace], { env: cliEnv(), encoding: "utf8" }),
    );
    const phone = info.project.name === "phone";
    const width = phone ? 390 : 1440;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    const capture = async (state: string) => {
      await expectNoSideScroll(page, width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(tmpdir(), "process-gate-shots", `${workspace}-${info.project.name}-${state}.png`),
        fullPage: true, scale: "css",
      });
    };
    const edit = page.getByRole("button", { name: "Edit evidence" });
    await signIn(viewer);
    await openPage(page, `/projects/releases/${recorded}/R1/current-process`);
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    const list = page.getByRole("list", { name: "Recorded steps" });
    const diagram = page.getByRole("region", { name: "Process diagram" });
    const steps = list.getByRole("listitem");
    await expect(steps).toHaveText([
      /^1Role: Stock clerk.*Path: Main.*Count stock/, /^2Role: Supervisor.*Path: Recount.*Check discrepancies/,
    ]);
    await expect(list.getByText("Path: Main")).toBeHidden();
    await expect(list.getByText("Path: Recount")).toBeVisible();
    if (phone) {
      await expect(diagram).toHaveCount(0);
    } else {
      await expect(diagram.getByRole("link")).toHaveText(["1", "2"]);
      expect(await diagram.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await diagram.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(200);
      await diagram.focus();
      await expect(diagram).toBeFocused();
      // The sticky role labels stay inside the diagram, so they never cover the app header.
      const covered = await diagram.evaluate(node => {
        const header = document.querySelector("header")!;
        window.scrollBy(0, node.getBoundingClientRect().top);
        const { left, top } = node.getBoundingClientRect();
        return { top, header: header.contains(document.elementFromPoint(left + 20, header.clientHeight / 2)) };
      });
      expect(covered).toEqual({ top: 0, header: true });
    }
    for (const row of await steps.all()) {
      await expect(row).toBeVisible();
      expect(await row.evaluate(node => [node, ...node.querySelectorAll("*")].every(element =>
        element.clientWidth <= 1 || (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight),
      ))).toBe(true);
    }
    await expect(page.getByText("Damaged packaging")).toBeVisible();
    await expect(page.getByText("Stock register", { exact: true })).toBeVisible();
    await expect(page.getByText("Catalogue")).toBeVisible();
    await expect(page.getByRole("paragraph").filter({ hasText: /^Gate met when/ })).toHaveText([
      /at least one step is listed and every step has a role .*path and step description/, /all exceptions are listed .*none/,
      /each handoff lists both sides .*none/, /at least one field is listed and each field has a name, current location, true source, sensitivity and planned handling/,
    ]);
    await expect(edit).toHaveCount(0);
    await capture("recorded");
    if (!phone) {
      await diagram.getByRole("link", { name: "Step 2, Supervisor" }).click();
      const target = page.locator("#step-2:target");
      await expect(target).toBeInViewport({ ratio: 1 });
      expect(await target.evaluate(card =>
        card.getBoundingClientRect().top >= document.querySelector("header")!.getBoundingClientRect().bottom,
      )).toBe(true);
      await page.goBack();
      await expect(page).toHaveURL(/current-process$/);
    }
    await openPage(page, `/projects/releases/${empty}/R1/current-process`);
    await expect(page.getByText("Morgan Lee (PM) drafts this.")).toBeVisible();
    await expect(edit).toHaveCount(0);
    await signIn(pm);
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    await expect(page.getByRole("heading", { name: "Not drafted yet" })).toBeVisible();
    await expect(edit).toBeVisible();
    await capture("empty");
    await edit.click();
    await expect(page.getByRole("button", { name: "Add step" })).toBeVisible();
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByLabel("Step 1", { exact: true }).fill("Discard this step");
    await page.getByRole("button", { name: "Cancel edits" }).click();
    await expect(page.getByText("Morgan Lee (PM) drafts this.")).toBeVisible();
    await edit.click();
    await expect(page.getByLabel("Step 1", { exact: true })).toHaveCount(0);
  });
}
