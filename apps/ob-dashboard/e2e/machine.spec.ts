




import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { textCount, textUnder } from "./text-size.ts";
import { cliEnv, MACHINE_PLANNING, MACHINE_ROWS, SEED_SCRIPT } from "./world.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));

test.beforeEach(() => {
  execFileSync("bun", [SEED_SCRIPT], { cwd: APP, env: cliEnv() });
});

function ob(...args: string[]): string {
  return execFileSync("bun", ["../cli/src/index.ts", ...args], { cwd: APP, env: cliEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/** The dot for a row's ticket, in the state label it must sit in. */
const dot = (page: Page, title: string, state: string): Locator => page.getByRole("img", { name: `${title}, in ${state}` });

test("each in-flight row sits in its state, and the one that waits on a person is counted", async ({ page }) => {
  await openPage(page, "/machine");
  await expect(page.getByRole("heading", { name: "Machine" })).toBeVisible();

  await expect(page.getByRole("list", { name: "Role state machine: roles" })).toBeVisible();
  await expect(page.getByRole("figure", { name: "Persona swimlanes" })).toHaveCount(0);
  await expect(page.getByText(/^3 in flight · \d+ in planning$/)).toBeVisible();
  await expect(dot(page, MACHINE_ROWS.queued.title, "Waiting for a free builder slot")).toHaveCount(1);
  await expect(dot(page, MACHINE_ROWS.handed.title, "Waiting for the sentinel")).toHaveCount(1);
  await expect(dot(page, MACHINE_ROWS.failed.title, "Start failed or stuck")).toHaveCount(1);

  await expect(page.getByText("2 need a person", { exact: true })).toBeVisible();
});

test("a claim from the CLI moves its dot to launching without a reload", async ({ page }) => {
  await openPage(page, "/machine");
  await expect(dot(page, MACHINE_ROWS.queued.title, "Waiting for a free builder slot")).toHaveCount(1);

  await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
  ob("spinoff", "claim", "--id", String(MACHINE_ROWS.queued.id), "--holder", "e2e");
  await expect(dot(page, MACHINE_ROWS.queued.title, "System starts the builder")).toHaveCount(1);
  await expect(dot(page, MACHINE_ROWS.queued.title, "Waiting for a free builder slot")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

test("closing a failed row's ticket from the CLI takes its dot off without a reload", async ({ page }) => {
  await openPage(page, "/machine");
  const failed = dot(page, MACHINE_ROWS.failed.title, "Start failed or stuck");
  await expect(failed).toHaveCount(1);

  const name = await failed.evaluate((el) => el.getAttribute("aria-label") ?? el.textContent ?? "");
  const ref = /\bOS-\d+\b/.exec(name)?.[0];
  expect(ref, `ticket ref in "${name}"`).toBeTruthy();
  await expect(page.getByText("2 need a person", { exact: true })).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
  ob("close", ref!);
  await expect(failed).toHaveCount(0);
  await expect(page.getByText(/^2 in flight · /)).toBeVisible();
  await expect(page.getByText("1 need a person", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

test("an open ticket with no row sits on its planning state, and a box's click lists its tickets", async ({ page }) => {
  await openPage(page, "/machine");
  await expect(dot(page, MACHINE_PLANNING.owner.title, "Owner answers a planning question")).toHaveCount(1);
  await expect(dot(page, MACHINE_PLANNING.drilled.title, "Architect shapes the ticket")).toHaveCount(1);
  const list = page.getByRole("button", { name: /^Owner answers a planning question \d+$/ });
  await expect(list).toHaveAttribute("aria-expanded", "false");


  await page.locator('div:has(> [data-measure="l:owner_plan_call"])').click({ position: { x: 4, y: 4 } });
  await expect(list).toHaveAttribute("aria-expanded", "true");
  const row = page.getByRole("button", { name: new RegExp(`${MACHINE_PLANNING.owner.title}$`) });
  await row.click();
  await expect(page.getByRole("dialog").getByText(MACHINE_PLANNING.owner.title)).toBeVisible();
});

test("an open ticket with no ## Drilled section and no check is in the backlog, and the architect's shaping state holds only drilled ones (OS-260)", async ({ page }) => {
  await openPage(page, "/machine");
  await expect(page.getByRole("button", { name: "Architect shapes the ticket 1", exact: true })).toBeVisible();


  const backlog = page.getByRole("button", { name: /^Waiting for the architect \d+$/ });
  await backlog.click();
  await expect(backlog).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: new RegExp(`${MACHINE_PLANNING.backlog.title}$`) })).toBeVisible();
});

test("on a phone the graph draws its labels at 14px or more and scrolls sideways in its own box", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "a phone's screen");
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, "/machine");
  const graph = page.getByTestId("machine-scroll");
  await expect(graph.getByText("idea looks complete", { exact: true })).toBeAttached();
  expect(await textCount(graph)).toBeGreaterThan(20);
  expect(await textUnder(graph)).toEqual([]);
  const widths = await graph.evaluate((el) => ({ box: el.clientWidth, graph: el.scrollWidth, left: el.scrollLeft }));
  expect(widths.graph).toBeGreaterThan(widths.box);

  expect(Math.abs(widths.left - (widths.graph - widths.box) / 2)).toBeLessThan(2);

  await expectNoSideScroll(page, 390);
});

test("no text on the page or in its header is under 14px", async ({ page }) => {
  await openPage(page, "/machine");
  await expect(page.getByTestId("machine-scroll").getByText("idea looks complete", { exact: true })).toBeAttached();
  const shown = page.locator("header, main");
  expect(await textCount(shown)).toBeGreaterThan(20);
  expect(await textUnder(shown)).toEqual([]);
});
