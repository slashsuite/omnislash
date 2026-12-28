import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

test("a Test PM confirms their own evidence until the question changes", async ({ page, context }, info) => {
  const { id, pm, owner, viewer } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "evidence", "test"], {
    env: cliEnv(), encoding: "utf8",
  }));
  const path = "/projects/releases/" + id + "/scoping";
  const visit = async (value: string) => {
    await context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await openPage(page, path + "?section=evidence");
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const save = async (name: string) => {
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().includes("_serverFn"));
    await button(name).click();
    expect((await response).ok()).toBe(true);
  };
  await visit(viewer);
  await expect(page.getByText("No owner", { exact: true })).toBeVisible();
  await expect(button("Assign owner")).toHaveCount(0);
  await visit(pm);
  await button("Assign owner").click();
  await page.getByRole("combobox", { name: "Owner" }).selectOption(String(owner));
  await page.getByRole("checkbox", { name: /Which delivery window/ }).check();
  await save("Save owner and links");
  await expect(page.getByText("Needs confirmation", { exact: true })).toBeVisible();
  await save("Confirm");
  await expect(page.getByText(/^Confirmed \d{4}-/)).toBeVisible();
  await expectNoSideScroll(page, page.viewportSize()!.width);
  await page.screenshot({ path: info.outputPath("confirmed.png"), fullPage: true });
  const check = page.getByRole("listitem").filter({ has: page.getByText("Evidence", { exact: true }) });
  await page.getByRole("tab", { name: "Checks", exact: true }).click();
  await expect(check).toContainText("Pass");
  await openPage(page, path + "?register=questions");
  await page.getByRole("button", { name: /Which delivery window/ }).click();
  await button("Edit").click();
  await page.getByLabel("Title", { exact: true }).fill("Which morning window?");
  await save("Save");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await openPage(page, path);
  await expect(check).toContainText("needs confirmation");
});
