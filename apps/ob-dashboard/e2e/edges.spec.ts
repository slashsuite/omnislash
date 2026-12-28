import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

test("Home, Queue, Projects and a release share the same left edge", async ({ page, context }, info) => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const phone = info.project.name === "phone";
  const rail = page.getByRole("complementary", { name: "Pages" });
  const heading = page.getByRole("main").getByRole("heading", { level: 1 });
  let edges;
  for (const width of phone ? [390] : [1440, 1024, 1920, 2560]) {
    await page.setViewportSize({ width, height: phone ? 844 : 960 });
    for (const path of ["/", "/queue", "/projects", "/projects/releases/PRJ-14/R1"]) {
      await openPage(page, path);
      await expect(heading).toBeVisible();
      await expectNoSideScroll(page, width);
      if (process.env.SIDEBAR_SHOTS) {
        const name = path.split("/")[2] === "releases" ? "release" : path.slice(1) || "home";
        await page.screenshot({ path: `${process.env.SIDEBAR_SHOTS}/${name}-${width}.png`, scale: "css" });
      }
      if (phone) {
        await expect(rail).toBeHidden();
        await expect(page.getByText("Menu", { exact: true })).toHaveCount(1);
      } else if (width >= 1440) {
        await expect(rail).toBeVisible();
        const left = await rail.evaluate(el => el.getBoundingClientRect().left);
        const content = await heading.evaluate(el => el.getBoundingClientRect().left);
        edges ??= { left, content };
        expect({ left, content }).toEqual(edges);
        expect(content).toBeGreaterThan(left);
      }
    }
  }
});

test("dashboard pages fit beside the sidebar at laptop width", async ({ page }) => {
  execFileSync("bun", [SEED_SCRIPT], { env: cliEnv() });
  await page.setViewportSize({ width: 1024, height: 900 });
  for (const path of ["/alerts", "/overview", "/tokens", "/models", "/machine", "/timeline", "/schedules"]) {
    await openPage(page, path);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoSideScroll(page, 1024);
  }
});

test("lists, releases and forms keep their width on a wide screen", async ({ page, context }, info) => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const phone = info.project.name === "phone";
  const heading = page.getByRole("main").getByRole("heading", { level: 1 });
  const pages = [
    ["/queue", 1120],
    ["/projects", 1120],
    ["/projects/my-work", 1120],
    ["/projects/steering", 1120],
    ["/projects/releases/PRJ-14/R1", 1200],
    ["/projects/requests/new", 800],
  ] as const;
  for (const width of phone ? [390] : [1024, 2560]) {
    await page.setViewportSize({ width, height: phone ? 844 : 960 });
    for (const [path, column] of pages) {
      await openPage(page, path);
      await expect(heading).toBeVisible();
      await expectNoSideScroll(page, width);
      if (width !== 2560) continue;
      // The column is the nearest box around the title that carries a width cap.
      const measured = await heading.evaluate(el => {
        let box = el.parentElement;
        while (box && getComputedStyle(box).maxWidth === "none") box = box.parentElement;
        return box?.getBoundingClientRect().width;
      });
      expect(measured, path).toBe(column);
    }
  }
});
