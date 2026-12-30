import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage, pageMenu, pagesNav } from "./nav.ts";
import { textUnder } from "./text-size.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  // Reserve the shared gate releases before navigation creates any intake requests.
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

test("navigate Jasper pages, switch workspaces and sign out", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  const width = phone ? 390 : 1440;
  await page.setViewportSize({ width, height: phone ? 844 : 900 });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const shots = process.env.JASPER_NAV_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const menu = pageMenu(page);
  const link = (name: string) => menu.getByRole("link", { name, exact: true });
  const unfold = async () => {
    if (phone) {
      await expect(link("All projects")).toBeHidden();
      await pagesNav(page, info);
    }
    await expect(link("All projects")).toBeVisible();
  };

  for (const workspace of ["Live", "Test"]) {
    const base = workspace === "Live" ? "/projects" : "/projects/test";
    await openPage(page, base + "/requests/new");
    const title = `Navigation ${workspace} ${info.project.name}`;
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Business").fill("Warehouse");
    await page.getByLabel("What goes wrong today?").fill("Counts take too long");
    await page.getByLabel("Who handles it").fill("Clerks use paper");
    await page.getByLabel("About how many").fill("Daily");
    await page.getByLabel("How will you know").fill("Faster counts");
    await page.getByLabel("Give an example").fill("Box of pens");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    const intake = new URL(page.url()).pathname;
    expect(intake).toMatch(workspace === "Live" ? /\/releases\/PRJ-\d+\/R1\/intake$/ : /\/releases\/TEST-\d+\/R1\/intake$/);

    for (const path of [intake, intake.replace(/\/intake$/, "")]) {
      await openPage(page, path);
      await expect(page.getByText("No sponsor yet", { exact: true })).toBeVisible();
      await expect(page.getByText("No stakeholders yet", { exact: true })).toBeVisible();
      await expectNoSideScroll(page, width);
    }

    const pages = { "All projects": base, "My work": base + "/my-work", "New request": base + "/requests/new", Steering: base + "/steering" };
    for (const [name, path] of Object.entries({ Intake: intake, ...pages })) {
      await openPage(page, path);

      const banner = page.getByRole("banner");
      await expect(banner).toBeVisible();

      const active = banner.getByRole("radio", { name: new RegExp("^" + workspace + "$", "i") });
      await expect(active).toBeChecked();
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(active).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => window.scrollTo(0, 0));
      if (name === "My work") await expect(page.getByRole("main").getByText(/^Staff/)).toHaveCount(0);
      const current = name === "Intake" ? "All projects" : name;
      const capture = async (suffix = "") => {
        await expectNoSideScroll(page, width);
        expect(await textUnder(page.locator("body"), 14)).toEqual([]);
        if (shots && name !== "New request") {
          await page.screenshot({ scale: "css", path: `${shots}/${workspace.toLowerCase()}-${name === "My work" ? "home" : name.toLowerCase()}-${width}${suffix}.png` });
        }
      };

      if (phone && name === "Intake") {
        await expect(link("All projects")).toBeHidden();
        const tabs = page.getByRole("navigation", { name: "Release pages" });
        await expect(tabs.getByRole("link")).toHaveText(["Overview", "Intake", "Current process", "Scoping", "Scoped gate", "Activity"]);
        const row = await tabs.evaluate(async nav => {
          await document.fonts.ready;
          const labels = Array.from(nav.querySelectorAll("a"), anchor => {
            const range = document.createRange();
            range.selectNodeContents(anchor);
            const box = range.getBoundingClientRect();
            const clear = [box.left + 1, box.right - 1].every(x =>
              anchor.contains(document.elementFromPoint(x, box.top + box.height / 2)));
            return { clear, size: getComputedStyle(anchor).fontSize };
          });
          return { scroll: nav.scrollWidth, width: nav.clientWidth, labels };
        });
        expect(row.scroll).toBeLessThanOrEqual(row.width);
        for (const label of row.labels) expect(label).toEqual({ clear: true, size: "14px" });
        await expect(page.getByRole("main")).toHaveCSS("font-size", "16px");
      }
      await capture();
      await unfold();
      if (name === "My work") await expect(menu.getByRole("button", { name: /^Account Staff / })).toBeVisible();
      for (const [label, href] of Object.entries(pages)) await expect(link(label)).toHaveAttribute("href", href);
      await expect(menu.locator('a[aria-current="page"]')).toHaveCount(1);
      await expect(link(current)).toHaveAttribute("aria-current", "page");
      await expect(menu.getByRole("radiogroup", { name: "Workspace" })).toHaveCount(0);
      if (phone) await capture("-open");
    }
    await link("All projects").click();
    await expect(page).toHaveURL(pages["All projects"]);
    await unfold();
    await link("Steering").click();
    await expect(page).toHaveURL(pages.Steering);
    await page.getByRole("banner").getByRole("radio", { name: workspace === "Live" ? "Test" : "Live" }).click();
    await expect(page).toHaveURL(workspace === "Live" ? "/projects/test/steering" : "/projects/steering");
  }

  await unfold();
  await page.route("**/projects/auth/sign-out", route =>
    route.fulfill({ status: 303, headers: { Location: "/projects/sign-in" } }));
  const post = page.waitForRequest("**/projects/auth/sign-out");
  await menu.getByRole("button", { name: /^Account Staff / }).click();
  await menu.getByRole("button", { name: "Sign out" }).click();
  expect((await post).method()).toBe("POST");
  await expect(page).toHaveURL("/projects/sign-in");
  await expect(menu).toHaveCount(0);
});

test("Projects keeps the header until sign-in and restores it on return", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
  const header = page.getByRole("banner");
  const checkProjects = async () => {
    await expect(header).toBeVisible();
    await expect(page.getByRole("main")).toHaveCount(1);
    const nav = await pagesNav(page, info);
    await expect(nav).toBeVisible();
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1);
    await expect(nav.getByRole("combobox", { name: "Team" })).toBeVisible();
    if (phone) await page.keyboard.press("Escape");
  };

  await openPage(page, "/projects/sign-in");
  await expect(header).toHaveCount(0);
  for (const path of ["/projects/my-work", "/projects/requests/new", "/projects/releases/PRJ-14/R1", "/projects"]) {
    await openPage(page, path);
    await checkProjects();
  }

  // Sign out normally posts a form and replaces the document. Exercise the router in place too.
  await page.evaluate(() => window.__TSR_ROUTER__!.navigate({ to: "/projects/sign-in" }));
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(header).toHaveCount(0);
  await page.evaluate(() => window.__TSR_ROUTER__!.navigate({ to: "/projects" }));
  await checkProjects();
});

test("missing releases keep their workspace when leaving Projects", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const banner = page.getByRole("banner");
  const testRadio = banner.getByRole("radio", { name: /^test$/i });
  const menu = pageMenu(page);
  for (const release of ["PRJ-99999/R1", "TEST-99999/R1/intake", "TEST-99999/R1"]) {
    const isTest = release.startsWith("TEST-");
    await openPage(page, `/projects/releases/${release}`);
    await expect(banner.getByRole("radio", { name: isTest ? /^test$/i : "Live" })).toBeChecked();
    if (isTest) await expect(banner.getByText(/^online|offline/)).toHaveCount(0);
    else await expect(banner.getByText(/^online/)).toBeInViewport({ ratio: 1 });
    await pagesNav(page, info);
    await expect(menu.getByRole("link", { name: "All projects", exact: true })).toHaveAttribute("href", isTest ? "/projects/test" : "/projects");

  }
  await menu.getByRole("link", { name: "All projects", exact: true }).click();
  await expect(page).toHaveURL("/projects/test");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(testRadio).toBeChecked();
  await expect(banner.getByText(/^online|offline/)).toHaveCount(0);
  await openPage(page, "/queue");
  await expect((await pagesNav(page, info)).getByRole("link", { name: "All projects", exact: true })).toHaveAttribute("href", "/projects/test");
});

test("team and Test survive a trip between Queue and My work", async ({ page, context }, info) => {
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  await openPage(page, "/queue?team=slash");
  const menu = await pagesNav(page, info);
  const link = (name: string) => menu.getByRole("link", { name, exact: true });
  await link("My work").click();
  await expect(page).toHaveURL("/projects/my-work");
  await page.getByRole("banner").getByRole("radio", { name: "Test" }).click();
  await expect(page).toHaveURL("/projects/test/my-work");
  await pagesNav(page, info);
  await link("Queue").click();
  await expect(page).toHaveURL("/projects/test/unavailable?page=queue");
  await page.getByRole("link", { name: "Return to Live" }).click();
  await expect(page).toHaveURL("/queue?team=slash");
  await pagesNav(page, info);
  await expect(link("My work")).toHaveAttribute("href", "/projects/test/my-work");
  await expect(link("All projects")).toHaveAttribute("href", "/projects/test");
});

test("the account footer opens Settings and returns focus on dismissal", async ({ page, context }, info) => {
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1024, height: 600 });
  await openPage(page, "/tokens");
  const menu = await pagesNav(page, info);
  const trigger = menu.getByRole("button", { name: "Account Staff staff@example.test, Settings, Tokens" });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await expect(menu.getByText("Settings · Tokens")).toBeVisible();
  const request = menu.getByRole("link", { name: "New request" });
  await expect(request).toBeInViewport({ ratio: 1 });
  const panel = menu.getByRole("dialog", { name: "Account" });
  if (phone) await trigger.tap();
  else await trigger.press("Enter");
  await expect(panel).toBeFocused();
  await expect(panel.getByRole("link")).toHaveText(["Tokens", "Models", "Machine", "Schedules"]);
  await expect(panel.getByRole("link", { name: "Tokens" })).toHaveAttribute("aria-current", "page");
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeInViewport({ ratio: 1 });
  if (phone) await panel.getByRole("button", { name: "Close account" }).tap();
  else await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await request.click();
  await expect(page).toHaveURL("/projects/requests/new");
  await context.clearCookies();
  await openPage(page, "/queue");
  const guest = await pagesNav(page, info);
  await guest.getByRole("button", { name: "Account Signed out · Sign in" }).click();
  await expect(guest.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await guest.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/projects/sign-in");
  await expect(page.getByRole("banner")).toHaveCount(0);
});

test("the workspace follows staff identity while the team survives Projects", async ({ page, context }, info) => {
  const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
  await signIn("intake-token");
  await openPage(page, "/projects");
  const nav = await pagesNav(page, info);
  await nav.getByRole("combobox", { name: "Team" }).selectOption("slash");
  if (info.project.name === "phone") await page.keyboard.press("Escape");
  await page.getByRole("banner").getByRole("radio", { name: "Test" }).click();
  await expect(page).toHaveURL("/projects/test");
  await pagesNav(page, info);
  await expect(nav.getByRole("combobox", { name: "Team" })).toHaveCount(0);
  await nav.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL("/projects/test/unavailable?page=home");
  await page.getByRole("link", { name: "Return to Live" }).click();
  await expect(page).toHaveURL("/?team=slash");
  const projects = page.getByRole("main").getByRole("link", { name: "Projects", exact: true });
  await expect(projects).toHaveAttribute("href", "/projects/test");
  await signIn("manager@example.test");
  await openPage(page, "/projects");
  await openPage(page, "/");
  await expect(page).toHaveURL("/?team=slash");
  await expect(page.getByRole("banner").getByRole("radio", { name: "Live" })).toBeChecked();
  await signIn("intake-token");
  await openPage(page, "/");
  await expect(projects).toHaveAttribute("href", "/projects/test");
});

test("keyboard users can skip navigation and reopen Menu on the active setting", async ({ page }, info) => {
  await openPage(page, "/schedules");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  if (info.project.name !== "phone") return;
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.focus();
  for (const key of ["Enter", "Escape"]) {
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await expect(pageMenu(page).getByRole("button", { name: /, Settings, Schedules$/ })).toBeInViewport();
    await page.keyboard.press(key);
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
  }
});

test("a pending account never offers Live before restoring Test", async ({ page, context }, info) => {
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  await openPage(page, "/projects/test");
  const pending = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async route => {
    await pending.promise;
    await route.continue();
  });
  await openPage(page, "/");
  const home = page.getByRole("main").getByRole("link", { name: "Projects", exact: true });
  const nav = await pagesNav(page, info);
  const work = nav.getByRole("link", { name: "My work", exact: true });
  try {
    await expect(home).toHaveCount(0);
    await expect(work).toBeDisabled();
    await expect(work).not.toHaveAttribute("href", /.+/);
  } finally {
    pending.resolve();
  }
  await expect(work).toHaveAttribute("href", "/projects/test/my-work");
  if (info.project.name === "phone") await page.keyboard.press("Escape");
  await expect(home).toHaveAttribute("href", "/projects/test");
});
