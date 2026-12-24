import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

test("switch project views and open the frozen gate in each workspace", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  const width = phone ? 390 : 1440;
  await page.setViewportSize({ width, height: phone ? 844 : 900 });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  for (const workspace of ["live", "test"]) {
    const base = workspace === "live" ? "/projects" : "/projects/test";
    await openPage(page, base);
    const capture = async (view: string) => {
      await expect(page.getByRole("button", { name: view + " view", pressed: true })).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
      await expectNoSideScroll(page, width);
      await page.screenshot({
        fullPage: true, scale: "css",
        path: `${tmpdir()}/projects-list-shots/${workspace}-${view}-${width}.png`,
      });
    };
    const gate = page.getByRole("link", { name: "Open Scoped gate" }).first();
    const findGate = async () => {
      const next = page.getByRole("button", { name: "Next" });
      while (!await gate.count() && await next.isEnabled()) await next.click();
      await expect(gate).toBeVisible();
    };
    await findGate();
    await capture("Table");
    const title = workspace === "live" ? "PRJ-14" : "Stock counts";
    const overview = "/projects/releases/" + (workspace === "live" ? "PRJ-14" : "TEST-1") + "/R1";
    await expect(page.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", overview);
    await page.getByRole("button", { name: "Board view" }).click();
    await expect(page.getByRole("heading", { name: /^4\. Scoped gate/ })).toBeVisible();
    await openPage(page, base);
    await capture("Board");
    await expect(page.getByRole("link", { name: new RegExp(title) }).first()).toHaveAttribute("href", overview);
    await page.getByRole("button", { name: "Table view" }).click();
    await findGate();
    await gate.click();
    await expect(page.getByRole("heading", { name: "Frozen items" })).toBeVisible();
  }
});

test("browse stages across the Projects board", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  await openPage(page, "/projects");
  const button = page.getByRole("button", { name: "Board view" });
  await button.click();
  const board = page.getByRole("region", { name: "Releases by stage" });
  await expect(board).toBeVisible();
  for (const width of phone ? [390] : [1440, 1920, 2560]) {
    await page.setViewportSize({ width, height: phone ? 844 : 1000 });
    await page.evaluate(() => document.fonts.ready);
    await expectNoSideScroll(page, width);
    const { lanes, overflow } = await board.evaluate(el => ({
      lanes: Array.from(el.children, lane => {
        const { left, top, bottom } = lane.getBoundingClientRect();
        return { left, top, bottom };
      }),
      overflow: el.scrollWidth - el.clientWidth,
    }));
    expect(lanes).toHaveLength(7);
    if (phone) {
      expect(overflow).toBe(0);
      for (const [i, lane] of lanes.entries()) {
        expect(lane.left).toBe(lanes[0]!.left);
        if (i) expect(lane.top).toBeGreaterThanOrEqual(lanes[i - 1]!.bottom);
      }
      continue;
    }
    for (const lane of lanes) expect(lane.top).toBe(lanes[0]!.top);
    if (width === 2560) {
      expect(overflow).toBe(0);
      continue;
    }
    expect(overflow).toBeGreaterThan(0);
    await button.focus();
    await page.keyboard.press("Tab");
    await expect(board).toBeFocused();
    const start = await board.evaluate(el => el.scrollLeft);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => board.evaluate(el => el.scrollLeft)).toBeGreaterThan(start);
  }
});
