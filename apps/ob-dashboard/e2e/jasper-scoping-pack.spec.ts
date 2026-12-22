import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["test", "live"]) {
  test(workspace + " document pack passes independent review until the PM revises a claim", async ({ page, context }, info) => {
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: 844 });
    const { id, pm, io } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "pack", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string; io: string };
    const visit = async (value: string, search = "") => {
      await context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
      await openPage(page, "/projects/releases/" + id + "/scoping" + search);
    };
    const check = page.getByRole("listitem").filter({ hasText: "Pack v2" });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const card = (name: string) => page.getByRole("article", { name });
    await visit(pm);
    await check.getByRole("button", { name: /Complete the pack/ }).click();
    await expect(page.getByText("0 of 0 items checked")).toBeVisible();
    for (const [kind, key] of [["Claim","C-1"], ["Purpose","P-1"]] as const) {
      await button("Add " + kind.toLowerCase()).click();
      await page.getByLabel(kind, { exact: true }).fill(kind + " for shipping");
      await page.getByLabel("Lawful ground").fill("Consent");
      await page.getByLabel("Fields", { exact: true }).fill("Address");
      await page.getByLabel("Recipients").fill("Dispatch");
      await page.getByLabel("Reviewer").fill("Team lead");
      await page.getByRole("combobox", { name: "Staff rule" }).selectOption("SR-1");
      await page.getByRole("combobox", { name: "Requirement" }).selectOption("F1");
      await page.getByRole("combobox", { name: "Acceptance test" }).selectOption("AC1");
      await expectNoSideScroll(page, width);
      await button("Save").click();
      await expect(card(key)).toContainText("Waiting for IO");
    }
    await visit(io);
    await check.getByRole("button", { name: /Review the pack/ }).click();
    for (const key of ["C-1","P-1"]) {
      await card(key).getByRole("button", { name: "Mark as checked" }).click();
      await expect(card(key).getByText("Checked", { exact: true })).toBeVisible();
    }
    await expectNoSideScroll(page, width);
    await page.getByRole("tab", { name: "Checks", exact: true }).click();
    await expect(check).toContainText("Pass");
    await page.reload();
    await expect(check).toContainText("Pass");
    await visit(pm, "?section=pack");
    await card("C-1").getByRole("button", { name: "Change" }).click();
    await page.getByRole("textbox", { name: "Claim", exact: true }).fill("Updated shipping claim");
    await button("Save").click();
    await expect(card("C-1")).toContainText("Waiting for IO");
    await page.getByRole("tab", { name: "Checks", exact: true }).click();
    await expect(check).toContainText("Pending");
  });
}
