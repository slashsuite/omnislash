import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { openPage, pagesNav, selectTeam } from "./nav.ts";
import { BASE_URL, cliEnv, GROUP_TEAM, SEED_SCRIPT } from "./world.ts";

test("the planning viewer can open a dependency and return to the scoped focus queue", async ({ page, context }, info) => {
  const { sample } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "day-focus"], { env: cliEnv(), encoding: "utf8" }));
  await openPage(page, "/focus");
  await expect(page.getByText("Focus account unavailable")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Verify the dispatch handoff" })).toHaveCount(0);
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);

  await openPage(page, "/");
  await selectTeam(page, GROUP_TEAM.name);
  await (await pagesNav(page, info)).getByRole("link", { name: "Today’s Focus" }).click();
  await expect(page).toHaveURL(/\/focus$/);
  await expect(page.getByRole("heading", { name: "Verify the dispatch handoff" })).toBeVisible();
  const upNext = page.getByRole("region", { name: "Up next" });
  const dependency = upNext.getByRole("button", { name: sample, exact: true });
  await page.getByRole("combobox", { name: "Project" }).selectOption("omnislash");
  await dependency.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByRole("heading", { name: "Prepare the audit sample" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(dependency).toBeFocused();
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue("omnislash");
  await expect((await pagesNav(page, info)).getByRole("link", { name: "Queue", exact: true }))
    .toHaveAttribute("href", `/queue?team=${GROUP_TEAM.name}`);
});
