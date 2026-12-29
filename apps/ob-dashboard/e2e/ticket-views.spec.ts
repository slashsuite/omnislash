import { execFileSync } from "node:child_process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { cliEnv, QUEUE_SEED, SEED_SCRIPT } from "./world.ts";

async function disclosure(page: Page, root: Locator, body: string) {
  const summary = root.getByText("Drilled (technical details)", { exact: true });
  const example = root.getByText("End of the example.");
  await expect(example).toBeHidden();
  await expect(root.getByRole("heading", { name: "Done when" })).toBeVisible();
  await expect(root.getByText("Existing sessions continue to work.")).toBeVisible();
  for (let i = 0; i < 30 && !(await summary.evaluate(s => s === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(summary).toBeFocused();
  await expect(example).toBeVisible();
  const fold = root.getByRole("group").filter({ hasText: "Drilled (technical details)" });
  await expect(fold.getByRole("heading")).toHaveText(["Drilled", "Cookie handling", "Quoted heading", "More cases"]);
  await expect(fold).toContainText(/Start with the session.*Keep the secure flag.*Preserve expiry.*## Inside the example.*Quoted heading.*End of the example/s);
  await expectNoSideScroll(page, page.viewportSize()!.width);
  await page.keyboard.press("Space");
  await expect(summary).toBeFocused();
  await expect(example).toBeHidden();
  await expect(root.getByText("Reload keeps the session.")).toBeVisible();
  await root.getByText("Original source", { exact: true }).click();
  await expect(root.getByText("## Drilled", { exact: false }).filter({ hasText: "## Summary" })).toHaveCount(1);
  expect(await root.getByText("## Summary", { exact: false }).textContent()).toBe(body);
}

test.afterEach(() => {
  execFileSync("bun", [SEED_SCRIPT, "ticket-views", "reset"], { env: cliEnv() });
});

test("read the technical details, visit the epic and sibling, then return to the selected queue", async ({ page }, info) => {
  if (info.project.name === "phone") await page.setViewportSize({ width: 390, height: 844 });
  const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "ticket-views"], { env: cliEnv(), encoding: "utf8" }));
  const show = (...args: string[]) => execFileSync("bun", ["../cli/src/index.ts", "show", fixture.member, ...args],
    { env: cliEnv(), encoding: "utf8" });
  const source = () => JSON.parse(show("--json")).body;
  const reviewInput = show();
  expect(reviewInput).toContain("## Drilled");
  expect(source()).toBe(fixture.body);
  await openPage(page, "/queue?team=slash");
  await page.getByRole("row", { name: QUEUE_SEED[0].title, exact: true }).getByRole("button", { name: fixture.member }).click();
  const drawer = page.getByRole("dialog");
  const main = page.getByRole("main");
  const capture = async (name: string) => {
    await expectNoSideScroll(page, page.viewportSize()!.width);
    if (process.env.TICKET_CAPTURES) await page.screenshot({ animations: "disabled", scale: "css", path: process.env.TICKET_CAPTURES + "/" + info.project.name + "-" + name + ".png" });
  };
  const progress = async (root: Locator) => {
    const strip = root.getByRole("list", { name: "Ticket progress" });
    await expect(strip.getByRole("listitem")).toHaveText(["Ready ✓", "Building", "Review", "Done"]);
    await expect(strip.getByText("Building")).toHaveAttribute("aria-current", "step");
    await expect(root.getByText("Next step")).toBeVisible();
  };
  await progress(drawer);
  await expect(drawer.getByText("Dispatch complexity 7/10 (complex)")).toBeVisible();
  await capture("drawer");
  await disclosure(page, drawer, fixture.body);
  await drawer.getByRole("link", { name: fixture.member, exact: true }).click();
  await expect(page).toHaveURL("/tickets/" + fixture.member);
  await expect(main.getByRole("heading", { name: QUEUE_SEED[0].title })).toBeVisible();
  await expect(main.getByText("Dispatch complexity 7/10 (complex)")).toBeVisible();
  await progress(main);
  await capture("ticket");
  if (process.env.TICKET_CAPTURES) {
    for (const text of ["Keep people signed in", "Next step", "For you"]) console.log(info.project.name, text, await main.getByText(text).boundingBox());
  }
  await disclosure(page, main, fixture.body);
  expect(source()).toBe(fixture.body);
  expect(show()).toBe(reviewInput);
  await main.getByRole("link", { name: QUEUE_SEED[1].title }).click();
  await expect(page).toHaveURL("/tickets/" + fixture.parent);
  await expect(main.getByText("0 of 2 tickets complete")).toBeVisible();
  await capture("epic");
  await main.getByRole("link", { name: "View ticket" }).click();
  await expect(page).toHaveURL("/tickets/" + fixture.parent + "?view=ticket");
  await main.getByRole("link", { name: "View epic" }).click();
  await main.getByRole("link", { name: QUEUE_SEED[2].title }).click();
  await expect(page).toHaveURL("/tickets/" + fixture.sibling);
  await expect(main.getByText("Drilled (technical details)")).toHaveCount(0);
  await expect(main.getByText("Complexity not recorded")).toBeVisible();
  await capture("unrated-ticket");
  await page.goBack();
  await expect(main.getByText("0 of 2 tickets complete")).toBeVisible();
  await main.getByRole("link", { name: "Epics", exact: true }).click();
  await expect(main.getByRole("link", { name: QUEUE_SEED[1].title })).toBeVisible();
  await main.getByRole("link", { name: "Ungrouped" }).click();
  await expect(main.getByRole("link", { name: QUEUE_SEED[3].title })).toBeVisible();
  await main.getByRole("link", { name: "Queue", exact: true }).click();
  await expect(page).toHaveURL("/queue?team=slash");
  await page.getByRole("row", { name: QUEUE_SEED[2].title, exact: true }).getByRole("button", { name: fixture.sibling }).click();
  await expect(drawer.getByText("Complexity not recorded")).toBeVisible();
  await capture("unrated-drawer");
});
