// The Alerts page, from a reseeded store, against the built app (e2e/serve.ts). The world (e2e/world.ts SCHEDULES) has
// a job failing run after run, so at least one alert is up. No spec acks or snoozes an alert, so the seed leaves the
// acks alone.
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openPage } from "./nav.ts";
import { textCount, textUnder } from "./text-size.ts";
import { cliEnv, SCHEDULES, SEED_SCRIPT } from "./world.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));

test.beforeEach(() => {
  execFileSync("bun", [SEED_SCRIPT], { cwd: APP, env: cliEnv() });
});

for (const size of [
  { name: "a phone", project: "phone", width: 390, height: 844 },
  { name: "a desktop", project: "desktop", width: 1440, height: 900 },
]) {
  test(`on ${size.name} no text on the page or in its header is under 14px, and each alert's buttons stay on screen`, async ({ page }, info) => {
    test.skip(info.project.name !== size.project, "each size runs on its own device");
    await page.setViewportSize({ width: size.width, height: size.height });
    await openPage(page, "/alerts");
    await expect(page.getByText(new RegExp(`scheduled job ${SCHEDULES.failing.name} has failed 2 runs in a row`))).toBeVisible();
    const shown = page.locator("header, main");
    expect(await textCount(shown)).toBeGreaterThan(5);
    expect(await textUnder(shown)).toEqual([]);
    // The label, the entity and the two buttons wrap rather than push the buttons off the screen.
    const ack = await page.getByRole("button", { name: "Ack", exact: true }).first().boundingBox();
    expect(ack).not.toBeNull();
    expect(ack!.x + ack!.width).toBeLessThanOrEqual(size.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}
