import { expect, type Page, type TestInfo } from "@playwright/test";

export async function openPage(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
}

export function pageMenu(page: Page) {
  return page.getByRole("group", { name: "Pages", exact: true })
    .or(page.getByRole("complementary", { name: "Pages", exact: true }));
}

export async function pagesNav(page: Page, info: TestInfo) {
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
  const nav = pageMenu(page);
  if (info.project.name === "phone") {
    await page.getByText("Menu", { exact: true }).click();
  }
  await expect(nav).toBeVisible();
  return nav;
}

/** The page itself does not scroll sideways on a screen `width` wide. Chromium widens innerWidth to fit a page that
 * overflows on an emulated phone, so this checks against the screen width and the root's clientWidth instead. */
export async function expectNoSideScroll(page: Page, width: number): Promise<void> {
  const doc = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(doc.scroll).toBeLessThanOrEqual(width);
  expect(doc.scroll).toBeLessThanOrEqual(doc.client);
}

export function teamPicker(page: Page) {
  // The dialog mounts before the desktop rail and unmounts on Close.
  return page.getByRole("combobox", { name: "Team", exact: true, includeHidden: true }).first();
}

export async function selectTeam(page: Page, value: string) {
  const picker = teamPicker(page);
  const folded = !(await picker.isVisible());
  if (folded) await page.getByText("Menu", { exact: true }).click();
  await picker.selectOption(value);
  if (folded) await page.keyboard.press("Escape");
}
