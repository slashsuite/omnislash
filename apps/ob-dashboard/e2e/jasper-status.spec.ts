import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { textUnder } from "./text-size.ts";
import { BASE_URL, cliEnv, E2E_DIR, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

async function readPills(page: Page) {
  return page.getByRole("main").evaluate(main => {
    // Let Chromium parse CSS colours and composite translucent layers in sRGB.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    function paint(color: string) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    function luminance() {
      const linear = (byte: number) => {
        const v = byte / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const rgb = ctx.getImageData(0, 0, 1, 1).data;
      return 0.2126 * linear(rgb[0]!) + 0.7152 * linear(rgb[1]!) + 0.0722 * linear(rgb[2]!);
    }
    return Array.from(main.querySelectorAll<HTMLElement>("[data-status]:not(a)"), pill => {
      const layers = [];
      for (let el: HTMLElement | null = pill; el; el = el.parentElement) layers.push(getComputedStyle(el).backgroundColor);
      paint("white");
      layers.reverse().forEach(paint);
      const bg = luminance();
      paint(getComputedStyle(pill).color);
      const fg = luminance();
      return { tone: pill.dataset.status, ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
    });
  });
}

for (const [workspace, path, key] of [["live", "/projects", "PRJ-14"], ["test", "/projects/test", "TEST-1"]] as const) {
  test(`Jasper ${workspace} release checks stay readable from intake to gate`, async ({ page, context }, info) => {
    const phone = info.project.name === "phone";
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn("intake-token");
    await openPage(page, path + "/requests/new");
    const title = `Stock review ${workspace} ${info.project.name}`;
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Business").fill("Warehouse");
    await page.getByLabel("What goes wrong today?").fill("Counts take too long");
    await page.getByLabel("Who handles it").fill("Clerks use paper");
    await page.getByLabel("About how many").fill("Daily");
    await page.getByLabel("How will you know").fill("Faster counts");
    await page.getByLabel("Give an example").fill("Box of pens");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    const tones = new Set<string>();
    for (const view of ["intake", "scoping", "scoping?register=questions", "gate"]) {
      if (view !== "intake") {
        await signIn("manager@example.test");
        await openPage(page, `/projects/releases/${key}/R1/${view}`);
      }
      const pills = await readPills(page);
      expect(pills.length).toBeGreaterThan(0);
      for (const { tone, ratio } of pills) {
        expect(ratio, view + " " + tone).toBeGreaterThanOrEqual(4.5);
        tones.add(tone!);
      }
      const words = page.getByText(/^(Pass|Fail|Passed|Pending|Gaps)$/);
      expect(await words.evaluateAll(nodes => nodes.filter(n => !n.closest("[data-status]:not(a)")).map(n => n.textContent))).toEqual([]);
      expect(await textUnder(page.getByRole("main"), 14)).toEqual([]);
      if (phone) await expectNoSideScroll(page, 390);
      await page.screenshot({ path: join(E2E_DIR, `${workspace}-${view}-${info.project.name}.png`), fullPage: true, scale: "css" });
    }
    expect([...tones].sort()).toEqual(["hot", "ok", "todo", "wait"]);
  });
}
