import { execFileSync } from "node:child_process";
import { backup, DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, DB_PATH, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

for (const [workspace, key] of [["Live", "PRJ-14"], ["Test", "TEST-1"]] as const) {
  test(`${workspace} overview links to failed checks and back to the release`, async ({ page, context }, info) => {
    const phone = info.project.name === "phone";
    const width = phone ? 390 : 1440;
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
    const base = `/projects/releases/${key}/R1`;
    await openPage(page, base);
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    const tabs = page.getByRole("navigation", { name: "Release pages" });
    const overview = tabs.getByRole("link", { name: "Overview" });
    await expect(overview).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link")).toHaveText(["Overview", "Intake", "Current process", "Scoping", "Scoped gate", "Activity"]);
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    for (const tab of await tabs.getByRole("link").all()) await expect(tab).toBeInViewport({ ratio: 1 });
    await expectNoSideScroll(page, width);
    await page.screenshot({
      path: join(tmpdir(), "overview-shots", `${workspace.toLowerCase()}-${width}.png`), fullPage: true, scale: "css",
    });
    for (const [area, action] of [["intake", "Complete the missing request."], ["scoping", "Record the cost estimate."]] as const) {
      const link = page.getByRole("link", { name: new RegExp(action) });
      const target = await link.getAttribute("href");
      expect(target).toContain(base + "/" + area + "#action-");
      await link.click();
      await expect(page).toHaveURL(target!);
      const failed = page.getByText(action, { exact: true });
      await expect(failed).toBeInViewport();
      expect(await failed.evaluate(el => el.parentElement?.id)).toBe(new URL(page.url()).hash.slice(1));
      await overview.click();
      await expect(page).toHaveURL(base);
      await expect(page.getByRole("heading", { name: "Waiting on" })).toBeVisible();
    }
    const menu = page.getByRole("complementary", { name: "Menu" });
    if (phone) await menu.getByText("Menu: Projects").click();
    await expect(menu.getByRole("link", { name: workspace, exact: true })).toHaveAttribute("aria-current", "true");
    const projects = menu.getByRole("link", { name: "Projects", exact: true });
    await expect(projects).toHaveAttribute("aria-current", "page");
    await projects.click();
    await expect(page).toHaveURL(workspace === "Test" ? "/projects/test" : "/projects");
  });
}

// Restore the shared store through SQLite while the test server keeps its connection open.
async function copyFixture(from: string, to: string) {
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    await backup(db, to);
  } finally {
    db.close();
  }
}

test.describe("Release overview fixtures", () => {
  test.beforeEach(async () => copyFixture(DB_PATH, test.info().outputPath("before.sqlite")));
  test.afterEach(async () => copyFixture(test.info().outputPath("before.sqlite"), DB_PATH));

  for (const workspace of ["live", "test"]) {
    test(`${workspace} staff follow a blocking question from Overview to its register`, async ({ page, context }, info) => {
      const phone = info.project.name === "phone";
      const width = phone ? 390 : 1440;
      await page.setViewportSize({ width, height: phone ? 844 : 900 });
      const env = cliEnv();
      const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "plans", workspace], {
        env, encoding: "utf8",
      })) as { id: string; viewer: string };
      const [initiative, release] = fixture.id.split("/");
      const base = "/projects/releases/" + fixture.id;
      await context.addCookies([{ name: "jasper_session", value: fixture.viewer, url: BASE_URL, httpOnly: true }]);
      const questions = page.getByRole("region", { name: "Next questions" });
      const progress = page.getByRole("region", { name: "Progress" });
      const capture = async (state: string) => {
        await page.evaluate(async () => { await document.fonts.ready; });
        await expectNoSideScroll(page, width);
        for (const region of [questions, progress]) {
          await expect(region).toBeVisible();
          expect(await region.evaluate(el => [el, ...el.querySelectorAll("*")].filter(node =>
            node.clientWidth && (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
          ).map(node => node.tagName))).toEqual([]);
        }
        const left = (await questions.boundingBox())!;
        const right = (await progress.boundingBox())!;
        if (phone) expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
        else expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
        await page.screenshot({
          path: join(tmpdir(), "overview-shots", `${workspace}-${state}-${width}.png`), fullPage: true, scale: "css",
        });
      };
      await openPage(page, base);
      await expect(questions.getByText("No open questions")).toBeVisible();
      await expect(progress.getByText("No items")).toHaveCount(2);
      await capture("empty");
      const add = (...args: string[]) => execFileSync("bun", ["../cli/src/index.ts", "plan", "add", ...args,
        "--project", "intake", "--initiative", initiative!, "--release", release!], { cwd: new URL("..", import.meta.url), env });
      add("scope", "Warehouse", "--in");
      add("question", "Which shift counts stock?", "--no-blocking");
      const title = "Who confirms the final stock count before the warehouse reopens?";
      add("question", title, "--owner", "Sam Lee, R&D", "--due", "2026-12-24");
      await openPage(page, base);
      const link = questions.getByRole("link", { name: /Blocking Sam Lee, R&D Due 2026-12-24/ });
      await expect(link).toContainText(title);
      await capture("populated");
      const owners = page.getByRole("region", { name: "Open questions by owner" });
      for (const owner of ["Sam Lee", "R&D", "Unassigned"]) {
        const row = owners.getByRole("link", { name: new RegExp("^" + owner + " ") });
        await expect(row).toContainText("1 open");
        await row.click();
        const list = page.getByRole("region", { name: "Questions", exact: true });
        await expect(list.getByRole("combobox", { name: "Status" })).toHaveValue("Open");
        await expect(list.getByRole("combobox", { name: "Owner" })).toHaveValue(owner === "Unassigned" ? "-" : "+" + owner);
        await expect(list.getByRole("listitem")).toHaveCount(1);
        await expect(list.getByRole("listitem")).toContainText(owner === "Unassigned" ? "Which shift counts stock?" : title);
        await page.goBack();
      }
      await link.click();
      await expect(page).toHaveURL(base + "/scoping?register=questions");
      await expect(page.getByRole("button", { name: /^Questions 2/ })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByText(title, { exact: true })).toBeVisible();
    });
  }

  test("active Intake shows the first three actions before scrolling and expands progress", async ({ page, context }, info) => {
    const key = execFileSync("bun", [SEED_SCRIPT, "overview-intake"], { env: cliEnv(), encoding: "utf8" }).trim();
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
    await openPage(page, `/projects/releases/${key}/R1`);
    const checks = page.getByRole("region", { name: "Open checks" });
    await page.evaluate(async () => { await document.fonts.ready; });
    for (const action of ["Complete the missing request.", "Review and record project overlap.", "Record the discovery budget."]) {
      await expect(checks.getByRole("listitem").filter({ hasText: action })).toBeInViewport({ ratio: 1 });
    }
    await expectNoSideScroll(page, width);
    await page.getByRole("button", { name: "Scoping and questions", expanded: false }).click();
    await expect(page.getByRole("heading", { name: "Progress" })).toBeVisible();
  });
});
