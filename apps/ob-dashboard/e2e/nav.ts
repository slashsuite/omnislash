// OS-24: the header's page nav, the way a person reaches it. On the phone project AppShell keeps the nav in its
// Menu (a <details>), so the Menu is opened first; from `md` the nav is in the header row.
import { expect, type Page, type TestInfo } from "@playwright/test";

export async function openPage(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("html[data-hydrated]")).toBeAttached();
}

/** The "Pages" nav, with the phone Menu opened when the nav lives in it. */
export async function pagesNav(page: Page, info: TestInfo) {
  if (info.project.name === "phone") await page.getByText("Menu", { exact: true }).click();
  const nav = page.getByRole("navigation", { name: "Pages" });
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
  return page.getByRole("combobox", { name: "Team", includeHidden: true });
}

export async function selectTeam(page: Page, value: string) {
  const picker = teamPicker(page);
  const folded = !(await picker.isVisible());
  if (folded) await page.getByText("Menu", { exact: true }).click();
  await picker.selectOption(value);
  if (folded) await page.keyboard.press("Escape");
}
