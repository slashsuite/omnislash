import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} freeze waits for evidence and requires the assigned PM`, async ({ page, context }, info) => {
    const { id, pm, viewer, owner } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "freeze", workspace],
      { env: cliEnv(), encoding: "utf8" }));
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: 844 });
    const path = "/projects/releases/" + id;
    const signIn = async (value: string, route = "/scoping") => {
      await context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
      await openPage(page, path + route);
    };
    const freeze = page.getByRole("button", { name: "Freeze the package" });
    await signIn(viewer);
    await expect(freeze).toBeDisabled();
    await expect(freeze).toHaveAccessibleDescription("Only the assigned PM can freeze this package.");
    await signIn(pm);
    await expect(freeze).toBeDisabled();
    await expect(freeze).toHaveAccessibleDescription("12 of 13 checks pass.");
    await expectNoSideScroll(page, width);
    if (workspace === "live") return;

    async function confirmAndFreeze(n: number) {
      await page.getByRole("tab", { name: "Evidence owners" }).click();
      for (const name of ["C-1", "P-1"]) {
        const item = page.getByRole("article", { name });
        await item.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(item.getByText(/^Confirmed /)).toBeVisible();
      }
      await page.getByRole("tab", { name: "Checks" }).click();
      await freeze.click();
      await expect(page.getByText(/Editing stops/)).toBeVisible();
      await expectNoSideScroll(page, width);
      await page.getByRole("button", { name: "Freeze and send to gate" }).click();
      await expect(page).toHaveURL(path + "/gate");
      await expect(page.getByText("Snapshot S-" + n + ", frozen by")).toBeVisible();
      await expect(page.getByText("Pass", { exact: true })).toHaveCount(13);
      await expectNoSideScroll(page, width);
    }
    await confirmAndFreeze(1);
    await signIn(owner, "/gate");
    await page.getByLabel("Reason for refusal").fill("Clarify the delivery window");
    await page.getByRole("button", { name: "Refuse and return to Scoping" }).click();
    await expect(page.getByRole("link", { name: "Open Scoping" })).toBeVisible();
    await signIn(pm);
    await expect(freeze).toBeEnabled();
    await page.getByRole("button", { name: /^Questions/ }).click();
    await page.getByRole("button", { name: /Which delivery window/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Edit" }).click();
    await dialog.getByLabel("Title", { exact: true }).fill("Which morning window?");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /^Readiness/ }).click();
    await expect(freeze).toBeDisabled();
    await expect(freeze).toHaveAccessibleDescription("12 of 13 checks pass.");
    await confirmAndFreeze(2);
    await page.getByText("Show 4 items", { exact: true }).click();
    await expect(page.getByText(/Which morning window/)).toBeVisible();
  });
}
