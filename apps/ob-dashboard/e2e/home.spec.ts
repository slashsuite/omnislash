import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { textUnder } from "./text-size.ts";
import { selectTeam, expectTeam, openPage, pagesNav } from "./nav.ts";
import { cliEnv, FOCUS_TITLES, GROUP_TEAM, QUEUE_SEED, REVIEW_NOTE, REVIEW_REF, REVIEW_TITLE, SEED_SCRIPT } from "./world.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));

function reseed(...args: string[]): void {
  execFileSync("bun", [SEED_SCRIPT, ...args], { cwd: APP, env: cliEnv() });
}

const card = (page: Page, title: string) => page.getByRole("article", { name: title, exact: true });
const drawer = (page: Page) => page.getByRole("dialog");

test.beforeEach(() => reseed());

// The ob-frame test checks every page's marking; this checks the nav a person sees, phone Menu included.
const PAGES = ["Home", "Today’s Focus", "Queue", "Timeline", "Alerts", "Overview", "All projects", "My work", "Steering", "New request"];

test("the sidebar lists Work and Projects and marks the current one", async ({ page }, info) => {
  await openPage(page, "/alerts");
  const nav = await pagesNav(page, info);
  await expect(nav.locator("details")).toHaveCount(0);
  await expect(nav.getByRole("link")).toHaveText(PAGES);
  expect(await textUnder(nav.or(page.getByRole("banner")), 14)).toEqual([]);
  await expect(nav.getByRole("link", { name: "Alerts", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.locator("[aria-current]")).toHaveCount(1);
});

test("selecting a team in the sidebar carries ?team= across page navigation", async ({ page }, info) => {
  await openPage(page, "/");
  await selectTeam(page, GROUP_TEAM.name);
  await expect(page).toHaveURL(new RegExp(`team=${GROUP_TEAM.name}`));

  const nav = await pagesNav(page, info);
  await nav.getByRole("button", { name: /^Account / }).click();
  await nav.getByRole("link", { name: "Tokens", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tokens\\?team=${GROUP_TEAM.name}`));
  await expectTeam(page, GROUP_TEAM.name);

  const nav2 = await pagesNav(page, info);
  await nav2.getByRole("button", { name: /^Account / }).click();
  await nav2.getByRole("link", { name: "Models", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/models\\?team=${GROUP_TEAM.name}`));
  await expectTeam(page, GROUP_TEAM.name);
});

test("home lists the builders waiting on you and today's ranked focus", async ({ page }) => {
  await openPage(page, "/");
  const review = card(page, "To review");
  await expect(review.getByRole("button")).toHaveCount(1);
  await expect(review.getByText(REVIEW_REF, { exact: true })).toBeVisible();
  await expect(review.getByText(REVIEW_NOTE, { exact: true })).toBeVisible();
  await expect(review.getByText(REVIEW_NOTE, { exact: true })).toHaveCSS("font-size", "16px");
  // Ranked: rank 1 first.
  const focus = card(page, "Focus").getByRole("button");
  await expect(focus).toHaveCount(FOCUS_TITLES.length);
  for (const [i, title] of FOCUS_TITLES.entries()) await expect(focus.nth(i)).toHaveAccessibleName(title);
});

test("home links to Projects at bare /projects, even with a team selected", async ({ page }) => {
  await openPage(page, `/?team=${GROUP_TEAM.name}`);
  const link = page.getByRole("main").getByRole("link", { name: "Projects", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/projects");
});

test("home says so when nothing waits on you and nothing is ranked", async ({ page }) => {
  reseed("home", "empty");
  await openPage(page, "/");
  await expect(page.getByText("Nothing to review: no builder is waiting on you.")).toBeVisible();
  await expect(page.getByText("No ranked focus: add an item to Today from its drawer.")).toBeVisible();
});

test("a To review row opens its ticket in the drawer", async ({ page }) => {
  await openPage(page, "/");
  await card(page, "To review").getByRole("button", { name: REVIEW_NOTE, exact: true }).click();
  await expect(drawer(page).getByRole("heading", { name: REVIEW_TITLE })).toBeVisible();
  await expect(drawer(page).getByText("Open", { exact: true })).toBeVisible();
});

test("a status change from the drawer saves", async ({ page }) => {
  await openPage(page, "/");
  await card(page, "Focus").getByRole("button", { name: FOCUS_TITLES[0], exact: true }).click();
  const d = drawer(page);
  await expect(d.getByRole("heading", { name: FOCUS_TITLES[0] })).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await d.getByRole("button", { name: "Start", exact: true }).click();
  await saved;
  await expect(d.getByText("In progress", { exact: true })).toBeVisible();

  // Saved, not just shown: a fresh load reads it back from the store.
  await page.reload();
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
  await card(page, "Focus").getByRole("button", { name: FOCUS_TITLES[0], exact: true }).click();
  await expect(drawer(page).getByText("In progress", { exact: true })).toBeVisible();
});

test("an omitted team restores the tab choice and explicit empty or invalid teams clear it", async ({ page }) => {
  for (const value of ["", "unknown"]) {
    await openPage(page, "/queue?team=slash");
    await openPage(page, "/alerts?keep=yes");
    await expect(page).toHaveURL(/keep=yes&team=slash/);
    await openPage(page, "/queue?keep=yes&team=" + value);
    await expect(page).toHaveURL("/queue?keep=yes");
    await page.reload();
    await expectTeam(page, "");
    await page.goBack();
    await expectTeam(page, "slash");
    await page.goForward();
    await expect(page).toHaveURL(/team=slash/);
  }
});

test("tickets keep canonical URLs and restore the team on return to Queue", async ({ page }) => {
  await openPage(page, "/queue?team=slash");
  const title = QUEUE_SEED[0].title;
  await page.getByRole("row", { name: title, exact: true }).getByRole("button", { name: /^[A-Z]+-\d+$/ }).click();
  const ticket = drawer(page).getByRole("link", { name: /^[A-Z]+-\d+$/ });
  const ref = await ticket.innerText();
  await ticket.click();
  await expect(page).toHaveURL("/tickets/" + ref);
  await page.getByRole("main").getByRole("link", { name: "Queue", exact: true }).click();
  await expect(page).toHaveURL("/queue?team=slash");
  await page.getByRole("banner").getByRole("link", { name: "OmniSlash" }).click();
  await expect(page).toHaveURL("/?team=slash");
  await page.getByRole("banner").getByRole("link", { name: /No alerts|alerts? need attention/ }).click();
  await expect(page).toHaveURL("/alerts?team=slash");
  await selectTeam(page, "");
  await expect(page).toHaveURL("/alerts");
  await page.reload();
  await expectTeam(page, "");
});

test("Home renders when optional account details are unavailable", async ({ page }, info) => {
  await page.route("**/_serverFn/**", route => route.abort());
  await openPage(page, "/");
  await expect(card(page, "Focus")).toBeVisible();
  if (info.project.name === "phone") {
    await expect(page.getByRole("main").getByText("Account check failed")).toBeVisible();
  }
  const nav = await pagesNav(page, info);
  await nav.getByRole("button", { name: "Account Lookup failed · Retry" }).click();
  await expect(nav.getByRole("link", { name: "All projects" })).toHaveAttribute("href", "/projects");
  await expect(nav.getByRole("link", { name: "Machine" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  await expect(nav.getByText("We couldn’t check your account.")).toBeVisible();
  await page.unroute("**/_serverFn/**");
  await nav.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(nav.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/projects/sign-in");
  await expect(page.getByRole("radio", { name: /^test$/i })).toHaveCount(0);
});

test("Home renders the unfiltered lists for an unknown team before hydration", async ({ request }) => {
  const response = await request.get("/?team=unknown");
  expect(response.ok()).toBe(true);
  const markup = (await response.text()).split("<body")[1]!.replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
  expect(markup).toContain(REVIEW_NOTE);
  expect(markup).toContain(FOCUS_TITLES[0]);
});
