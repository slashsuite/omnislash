import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { textUnder } from "./text-size.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

const headerProjects = (page: Page) => page.getByRole("navigation", { name: "Pages", exact: true, includeHidden: true })
  .getByRole("link", { name: "Projects", exact: true, includeHidden: true });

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
  const menu = page.getByRole("complementary", { name: "Menu" });
  const link = (name: string) => menu.getByRole("link", { name, exact: true });
  const unfold = async () => {
    if (phone) {
      await expect(link("Projects")).toBeHidden();
      await menu.getByText(/^Menu:/).click();
    }
    await expect(link("Projects")).toBeVisible();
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

    const pages = { Projects: base, "My work": base + "/my-work", "New request": base + "/requests/new", Steering: base + "/steering" };
    for (const [name, path] of Object.entries({ Intake: intake, ...pages })) {
      await openPage(page, path);
      await expect(menu).toBeVisible();
      const banner = page.getByRole("banner");
      await expect(banner).toHaveCSS("height", "57px");
      await expect(headerProjects(page)).toHaveAttribute("href", base);
      if (workspace === "Test") {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await expect(banner.getByText("TEST", { exact: true })).toBeInViewport({ ratio: 1 });
        await page.evaluate(() => window.scrollTo(0, 0));
      } else {
        await expect(page.getByText("TEST", { exact: true })).toHaveCount(0);
      }
      if (name === "My work") await expect(page.getByRole("main").getByText(/^Signed in as Staff/).and(page.locator(":not(aside *)"))).toHaveCount(0);
      const current = name === "Intake" ? "Projects" : name;
      const capture = async (suffix = "") => {
        await expectNoSideScroll(page, width);
        expect(await textUnder(page.locator("body"), 14)).toEqual([]);
        if (shots && name !== "New request") {
          await page.screenshot({ scale: "css", path: `${shots}/${workspace.toLowerCase()}-${name === "My work" ? "home" : name.toLowerCase()}-${width}${suffix}.png` });
        }
      };
      if (phone) await expect(menu.getByText(`Menu: ${current}`, { exact: true })).toBeVisible();
      if (phone && name === "Intake") {
        await expect(link("Projects")).toBeHidden();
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
      if (name === "My work") await expect(menu.getByText(/^Signed in as Staff/)).toBeVisible();
      for (const [label, href] of Object.entries(pages)) await expect(link(label)).toHaveAttribute("href", href);
      await expect(link(current)).toHaveAttribute("aria-current", "page");
      await expect(link(workspace)).toHaveAttribute("aria-current", "true");
      if (phone) await capture("-open");
    }
    await link("Projects").click();
    await expect(page).toHaveURL(pages.Projects);
    await unfold();
    await link("Steering").click();
    await expect(page).toHaveURL(pages.Steering);
    await unfold();
    await link(workspace === "Live" ? "Test" : "Live").click();
    await expect(page).toHaveURL(workspace === "Live" ? "/projects/test/steering" : "/projects/steering");
  }

  await unfold();
  await page.route("**/projects/auth/sign-out", route =>
    route.fulfill({ status: 303, headers: { Location: "/projects/sign-in" } }));
  const post = page.waitForRequest("**/projects/auth/sign-out");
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
    if (phone) await header.getByText("Menu", { exact: true }).click();
    const nav = header.getByRole("navigation", { name: "Pages", exact: true });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("combobox", { name: "Team", includeHidden: true })).toHaveCount(0);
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

test("missing releases keep their workspace until leaving Projects", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const banner = page.getByRole("banner");
  const pill = banner.getByText("TEST", { exact: true });
  const menu = page.getByRole("complementary", { name: "Menu" });
  for (const release of ["PRJ-99999/R1", "TEST-99999/R1/intake", "TEST-99999/R1"]) {
    const isTest = release.startsWith("TEST-");
    await openPage(page, `/projects/releases/${release}`);
    if (isTest) await expect(pill).toBeVisible();
    else await expect(pill).toHaveCount(0);
    await expect(headerProjects(page)).toHaveAttribute("href", isTest ? "/projects/test" : "/projects");
    await expect(banner.getByText(/^online/)).toBeInViewport({ ratio: 1 });
    if (phone) await menu.getByText(/^Menu:/).click();
    await expect(menu.getByRole("link", { name: isTest ? "Test" : "Live", exact: true })).toHaveAttribute("aria-current", "true");
  }
  if (phone) await banner.getByText("Menu", { exact: true }).click();
  await headerProjects(page).click();
  await expect(page).toHaveURL("/projects/test");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(pill).toBeVisible();
  await expect(banner.getByText(/^online/)).toBeInViewport({ ratio: 1 });
  await openPage(page, "/queue");
  await expect(headerProjects(page)).toHaveAttribute("href", "/projects");
});
