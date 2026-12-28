import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} staff follow discovery and freeze readiness links`, async ({ page, context }, info) => {
    const { id, intake, pm } = JSON.parse(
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
        path: join(tmpdir(), "project-empty-shots", `${workspace}-${info.project.name}-${state}.png`),
        fullPage: true, scale: "css",
      });
    };
    await signIn(pm);
    const process = `/projects/releases/${intake}/current-process`;
    await openPage(page, process);
    await expect(page.getByText(/After the sponsor starts discovery/)).toBeVisible();
    await capture("process");
    await page.getByRole("link", { name: "Open Intake" }).click();
    await expect(page).toHaveURL(`/projects/releases/${intake}/intake`);
    await page.getByRole("link", { name: "Current process", exact: true }).click();
    await expect(page).toHaveURL(process);

    const gate = `/projects/releases/${id}/gate`;
    await openPage(page, gate);
    const count = page.getByRole("heading", { name: /^\d+ of [1-9]\d* checks pass$/ });
    await expect(count).toBeVisible();
    const summary = await count.innerText();
    await capture("gate");
    await page.getByRole("link", { name: "Open Scoping" }).click();
    await expect(page).toHaveURL(`/projects/releases/${id}/scoping`);
    const freeze = page.getByRole("button", { name: "Freeze the package" });
    await expect(freeze).toBeDisabled();
    await expect(freeze).toHaveAccessibleDescription(summary + ".");
    await expect(page.getByText(summary + ".", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Scoped gate", exact: true }).click();
    await expect(page).toHaveURL(gate);
    await expect(count).toHaveText(summary);
  });
}
