import { expect, test } from "@playwright/test";
import { textUnder } from "./text-size.ts";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL } from "./world.ts";

test("signed-in Jasper hydrates and saves a new request by POST", async ({ page, context }, testInfo) => {
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  // TanStack deletes $_TSR as soon as hydration and streaming both finish.
  // Retain the original object so we can check its flag after the React effect runs.
  await page.addInitScript(() => {
    Object.defineProperty(window, "$_TSR", {
      configurable: true,
      set(value) {
        Object.defineProperty(window, "$_TSR", { configurable: true, writable: true, value });
        Object.defineProperty(window, "initialRouter", { value });
      },
    });
  });
  const main = page.getByRole("main");
  async function checkLayout() {
    await expect(main).toHaveCount(1);
    expect(await textUnder(main, 14)).toEqual([]);
    await expectNoSideScroll(page, page.viewportSize()!.width);
  }
  for (const prefix of ["PRJ", "TEST"]) {
    await openPage(page, prefix === "PRJ" ? "/projects/requests/new" : "/projects/test/requests/new");
    expect(await page.evaluate(() => Reflect.get(window, "initialRouter")?.hydrated)).toBe(true);

    const title = `Stock review ${prefix} ${testInfo.project.name}`;
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Business").fill("Warehouse");
    await page.getByLabel("What goes wrong today?").fill("Counts take too long");
    await page.getByLabel("Who handles it").fill("Clerks use paper");
    await page.getByLabel("About how many").fill("Daily");
    await page.getByLabel("How will you know").fill("Faster counts");
    await page.getByLabel("Give an example").fill("Box of pens");

    const save = page.waitForResponse(response =>
      new URL(response.url()).pathname.startsWith("/_serverFn/") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Save" }).click();
    expect((await save).ok()).toBe(true);
    await expect(page).toHaveURL(new RegExp(`/projects/releases/${prefix}-[0-9]+/R1/intake$`));
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(title);
    await checkLayout();
    await main.getByRole("button", { name: "Edit" }).click();
    await expect(main.getByRole("heading", { level: 2, name: "Edit request" })).toBeVisible();
    await expect(heading).toHaveText(title);
    await checkLayout();
    const scoping = main.getByRole("navigation", { name: "Release pages" }).getByRole("link", { name: "Scoping" });
    await scoping.click();
    await expect(page).toHaveURL(/\/scoping$/);
    await expect(scoping).toHaveAttribute("aria-current", "page");
    await expect(heading).toHaveText(title);
    await checkLayout();
  }
});
