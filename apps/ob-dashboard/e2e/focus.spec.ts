import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { expectTeam, openPage, pagesNav, selectTeam } from "./nav.ts";
import { BASE_URL, cliEnv, GROUP_TEAM, MACHINE_PROJECT, PORT, QUEUE_PROJECT, SEED_SCRIPT, UNCONFIGURED_PORT, UNCONFIGURED_URL } from "./world.ts";

function seed(port = PORT, clear = false) {
  return JSON.parse(execFileSync("bun", [SEED_SCRIPT, "day-focus", clear ? "clear" : "seed"], {
    env: { ...cliEnv(), OB_DASHBOARD_E2E_PORT: String(port) }, encoding: "utf8",
  }));
}

test.afterEach(() => { seed(PORT, true); });

async function unavailable(page: Page, baseURL: string, token?: string) {
  if (token) await page.context().addCookies([{ name: "jasper_session", value: token, url: baseURL, httpOnly: true }]);
  const response = await page.goto(`${baseURL}/focus`);
  await expect(page.getByText("Focus account unavailable")).toBeVisible();
  if (token) await expect(page.getByRole("button", { name: token === "intake-token" ? /^Account Staff staff@example\.test/ : /^Account Colleague colleague@example\.test/ })).toBeVisible();
  else await expect(page.getByRole("button", { name: "Account Signed out · Sign in" })).toBeVisible();
  const privateContent = /Verify the dispatch handoff|Reconcile the handoff export|Prepare the audit sample|Check manifest|shipment ready/;
  expect(await response!.text()).not.toMatch(privateContent);
  await expect(page.getByRole("main")).not.toContainText(privateContent);
  await expect(page.getByRole("navigation", { name: "Focus section counts" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open Queue" }).click();
  await expect(page.getByRole("heading", { name: "Queue", exact: true })).toBeVisible();
  await expect(page.getByText("Reconcile the handoff export", { exact: true })).toBeVisible();
}

test("signed-out visitors can reach Queue without a plan", async ({ page }) => {
  seed();
  await unavailable(page, BASE_URL);
});

test("a different signed-in staff viewer cannot read the plan", async ({ page }) => {
  seed();
  await unavailable(page, BASE_URL, "colleague-token");
});

test("a signed-in viewer on an unconfigured server can still use Queue", async ({ page }) => {
  seed(UNCONFIGURED_PORT);
  await unavailable(page, UNCONFIGURED_URL, "intake-token");
});

test("the planning viewer can open a dependency and return to the scoped focus queue", async ({ page, context }, info) => {
  const { sample } = seed();
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  await openPage(page, "/");
  await selectTeam(page, MACHINE_PROJECT);
  await expect(page).toHaveURL(new RegExp(`team=${MACHINE_PROJECT}`));
  await (await pagesNav(page, info)).getByRole("link", { name: "Today’s Focus" }).click();
  await expect(page).toHaveURL(/\/focus$/);
  await expect(page.getByRole("heading", { name: "Verify the dispatch handoff" })).toBeVisible();
  const counts = page.getByRole("navigation", { name: "Focus section counts" }).getByRole("link");
  await expectTeam(page, "");
  await expect(counts).toHaveText(["15 Up next", "3 In progress", "2 Awaiting review", "2 Completed today"]);
  for (const title of ["Up next", "In progress", "Awaiting review", "Completed today"]) {
    await counts.filter({ hasText: title }).click();
    await expect(page.getByRole("region", { name: title })).toBeInViewport();
  }
  const drawer = page.getByRole("dialog");
  await page.getByRole("region", { name: "Completed today" }).getByRole("button", { name: /taskslash shipment done/ }).click();
  await expect(drawer.getByText(/Completed at \d{2}:\d{2} · UTC/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await selectTeam(page, GROUP_TEAM.name);
  await expect(counts).toHaveText(["14 Up next", "2 In progress", "1 Awaiting review", "1 Completed today"]);
  const project = page.getByRole("combobox", { name: "Project" });
  await project.selectOption(QUEUE_PROJECT);
  await expect(counts).toHaveText(["13 Up next", "1 In progress", "0 Awaiting review", "0 Completed today"]);
  const upNext = page.getByRole("region", { name: "Up next" });
  const dependency = upNext.getByRole("button", { name: sample, exact: true });
  await dependency.scrollIntoViewIfNeeded();
  await dependency.focus();
  const offset = await page.evaluate(() => window.scrollY);
  expect(offset).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await expect(drawer.getByRole("heading", { name: "Prepare the audit sample" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(dependency).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
  const ticket = upNext.getByRole("button", { name: /Reconcile the handoff export/ });
  await ticket.click();
  const nested = drawer.getByRole("button", { name: /Prepare the audit sample/ });
  await nested.click();
  const back = drawer.getByRole("button", { name: "Back to ticket" });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(nested).toBeFocused();
  await expect(nested).toBeInViewport();
  await nested.press("Enter");
  await expect(back).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ticket).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
  await ticket.click();
  await drawer.getByRole("button", { name: "Close ticket" }).click();
  await expect(ticket).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
  await expectTeam(page, GROUP_TEAM.name);
  await expect(project).toHaveValue(QUEUE_PROJECT);
  await expect((await pagesNav(page, info)).getByRole("link", { name: "Queue", exact: true }))
    .toHaveAttribute("href", `/queue?team=${MACHINE_PROJECT}`);
});
