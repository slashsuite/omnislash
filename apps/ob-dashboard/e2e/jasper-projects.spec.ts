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
