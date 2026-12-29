import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

function seed(workspace: string, mode = "independent") {
  return JSON.parse(execFileSync("bun", [SEED_SCRIPT, "signing", workspace, mode], { env: cliEnv(), encoding: "utf8" }));
}

async function openGate(page: Page, id: string, value: string) {
  await page.context().addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
  await openPage(page, "/projects/releases/" + id + "/gate");
}

async function sign(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByText("Sign snapshot S-1? You cannot undo a signature.")).toBeVisible();
  await page.getByRole("button", { name: "Sign", exact: true }).click();
}

for (const workspace of ["test", "live"]) {
  test(workspace + " staff sign or return a frozen package", async ({ page }, info) => {
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: 844 });
    const { id, owner, io } = seed(workspace);
    await openGate(page, id, owner);
    await sign(page, "Sign package");
    await expect(page.getByText(/^Signed by Owner on /)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Stage 4 of 7/)).toBeVisible();
    await openGate(page, id, io);
    await sign(page, "Sign pack v2");
    await expect(page.getByRole("heading", { name: "Scope approved" })).toBeVisible();
    await expect(page.getByText(/Stage 5 of 7/)).toBeVisible();
    await expect(page.getByText(/^Signed by Officer on /)).toBeVisible();
    await expect(page.getByText(/^Signed by Owner on /)).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Sign pack|Refuse )/ })).toHaveCount(0);
    await expectNoSideScroll(page, width);

    const other = seed(workspace);
    await openGate(page, other.id, other.io);
    await page.getByLabel("Reason for refusal").fill("Clarify the delivery window");
    await page.getByRole("button", { name: "Refuse and return to Scoping" }).click();
    await expect(page.getByText("Returned to Scoping.")).toBeVisible();
    await page.getByRole("link", { name: "Open Scoping" }).click();
    await expect(page.getByText(/Returned from the Scoped gate on .*: Clarify the delivery window/)).toBeVisible();
    await expectNoSideScroll(page, width);
  });

  test(workspace + " Solo requires two confirmations", async ({ page }, info) => {
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: 844 });
    const { id, owner } = seed(workspace, "solo");
    await openGate(page, id, owner);
    const order = workspace === "test" ? ["Sign package", "Sign pack v2"] : ["Sign pack v2", "Sign package"];
    const stale = await page.context().newPage();
    await stale.setViewportSize({ width, height: 844 });
    await openGate(stale, id, owner);
    await sign(page, order[0]!);
    await expect(page.getByText("Solo sign-off")).toBeVisible();
    await expect(page.getByText(/Stage 4 of 7/)).toBeVisible();
    await expectNoSideScroll(page, width);
    await expect(stale.getByText("Solo sign-off")).toHaveCount(0);
    await sign(stale, order[1]!);
    await expect(stale.getByRole("alert")).toContainText("Reload the gate before you sign.");
    await stale.getByRole("button", { name: "Reload gate" }).click();
    await expect(stale.getByText("Solo sign-off")).toBeVisible();
    await expect(stale.getByText(/Stage 4 of 7/)).toBeVisible();
    await expect(stale.getByText(/^Signed by Owner on /)).toHaveCount(1);
    await sign(stale, order[1]!);
    await expect(stale.getByRole("heading", { name: "Scope approved" })).toBeVisible();
    await expect(stale.getByText(/Stage 5 of 7/)).toBeVisible();
    await stale.close();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Scope approved" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Solo sign-off")).toBeVisible();
    await expect(page.getByText(/^Signed by Owner on /)).toHaveCount(2);
    await expect(page.getByText(/Stage 5 of 7/)).toBeVisible();
    await expectNoSideScroll(page, width);
  });
}
