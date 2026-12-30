// OS-312: the Schedules page, each test from a reseeded store, against the built app (e2e/serve.ts). The world
// (e2e/world.ts SCHEDULES): db-copy has failed its last two runs, morning-sync succeeded once. Each write is read
// back through the CLI, so it is in the store and not just on the page.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openPage, pagesNav } from "./nav.ts";
import { cliEnv, SCHEDULE_FAILED_TAIL, SCHEDULES, SEED_SCRIPT } from "./world.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const FAILING = SCHEDULES.failing.name;
const HEALTHY = SCHEDULES.healthy.name;

function reseed(...args: string[]): void {
  execFileSync("bun", [SEED_SCRIPT, ...args], { cwd: APP, env: cliEnv() });
}

/** `ob schedule list --all --json`: the store's jobs as the CLI reads them. */
function stored(): { name: string; enabled: boolean; next_run_at: string | null }[] {
  return JSON.parse(execFileSync("bun", ["../cli/src/index.ts", "schedule", "list", "--all", "--json"], { cwd: APP, env: cliEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
}
const job = (name: string) => stored().find((j) => j.name === name);

const card = (page: Page, name: string) => page.getByRole("article", { name, exact: true });

/** Click a write and wait for its server function to answer. */
async function save(page: Page, click: () => Promise<void>): Promise<void> {
  const saved = page.waitForResponse((r) => r.url().includes("/_serverFn/") && r.request().method() === "POST");
  await click();
  await saved;
}

test.beforeEach(() => reseed());

test("the nav reaches Schedules, which says how to add a job when there is none", async ({ page }, info) => {
  reseed("schedules", "empty");
  await openPage(page, "/");
  const nav = await pagesNav(page, info);
  await nav.getByRole("button", { name: /^Account / }).click();
  await nav.getByRole("link", { name: "Schedules", exact: true }).click();
  await expect(page).toHaveURL(/\/schedules$/);
  await expect(page.getByRole("heading", { name: "No scheduled jobs" })).toBeVisible();
  await expect(page.getByText("ob schedule add", { exact: true })).toBeVisible();
});

test("each job is a card with its schedule, target, last run and failure streak", async ({ page }) => {
  await openPage(page, "/schedules");
  const failing = card(page, FAILING);
  await expect(failing.getByText("every 1h", { exact: true })).toBeVisible();
  await expect(failing.getByText(SCHEDULES.failing.command, { exact: true })).toBeVisible();
  await expect(failing.getByText("on desk", { exact: true })).toBeVisible();
  await expect(failing.getByText("runs through good night", { exact: true })).toBeVisible();
  await expect(failing.getByText("2 failures in a row", { exact: true })).toBeVisible();
  await expect(failing.getByText("exit 1: write failed: disk full", { exact: true })).toBeVisible();
  const healthy = card(page, HEALTHY);
  await expect(healthy.getByText("cron 0 9 * * 1-5", { exact: true })).toBeVisible();
  await expect(healthy.getByText("succeeded", { exact: true }).first()).toBeVisible();
  await expect(healthy.getByText(/failures in a row/)).toHaveCount(0);
});

test("a job's recent runs open with their host, exit code and output", async ({ page }) => {
  await openPage(page, "/schedules");
  const failing = card(page, FAILING);
  await failing.getByRole("button", { name: "Recent runs (2)" }).click();
  const runs = failing.getByRole("article", { name: /^Run \d+$/ });
  await expect(runs).toHaveCount(2);
  await expect(runs.first().getByText("host desk · exit 1", { exact: true })).toBeVisible();
  await expect(runs.first().getByText("Output (last lines)")).toBeVisible();
  await expect(runs.first()).toContainText("disk full");
});

test("no text on the page is under 14px, run history open", async ({ page }) => {
  await openPage(page, "/schedules");
  await card(page, FAILING).getByRole("button", { name: "Recent runs (2)" }).click();
  await expect(card(page, FAILING).getByText("Output (last lines)")).toBeVisible();
  const small = await page.locator("main").evaluate((main) => {
    const out: string[] = [];
    const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.getClientRects().length === 0) continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px < 14) out.push(`${px}px: ${n.textContent.trim().slice(0, 40)}`);
    }
    return out;
  });
  expect(small).toEqual([]);
});

test("pause and resume save to the store", async ({ page }) => {
  await openPage(page, "/schedules");
  const healthy = card(page, HEALTHY);
  await save(page, () => healthy.getByRole("button", { name: "Pause", exact: true }).click());
  await expect(healthy.getByText("paused", { exact: true })).toBeVisible();
  await expect(healthy.getByRole("button", { name: "Run now" })).toBeDisabled();
  expect(job(HEALTHY)?.enabled).toBe(false);
  await save(page, () => healthy.getByRole("button", { name: "Resume", exact: true }).click());
  await expect(healthy.getByText("enabled", { exact: true })).toBeVisible();
  expect(job(HEALTHY)?.enabled).toBe(true);
});

test("run now makes the job due and runs nothing on the page", async ({ page }) => {
  await openPage(page, "/schedules");
  const before = job(FAILING)!.next_run_at!;
  const clicked = Date.now();
  await save(page, () => card(page, FAILING).getByRole("button", { name: "Run now" }).click());
  const after = job(FAILING)!.next_run_at!;
  expect(after).not.toBe(before);
  expect(Math.abs(Date.parse(after) - clicked)).toBeLessThan(60_000);
  // OS-315: the page reads it as a time a person reads, the ISO in its title.
  const next = card(page, FAILING).locator(`time[datetime="${after}"]`);
  await expect(next).toHaveAttribute("title", after);
  await expect(next).toHaveText(/^(due now|just now|in 1 min|overdue by 1 min), \d\d:\d\d$/);
  // No run was started: run history is still the seeded two.
  await expect(card(page, FAILING).getByRole("button", { name: "Recent runs (2)" })).toBeVisible();
});

// OS-315: on a 390px phone the action buttons squeezed the job name until it broke mid-word ("deploy-/check").
test("no job name breaks mid-word, and the buttons sit under the title", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, "/schedules");
  for (const name of [FAILING, HEALTHY]) {
    const heading = card(page, name).getByRole("heading", { name, exact: true });
    await expect(heading).toBeVisible();
    // Each word of the title is one box: a word split over two lines has two.
    const split = await heading.evaluate((h) => {
      const out: string[] = [];
      const walk = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const text = n.textContent ?? "";
        for (const m of text.matchAll(/\S+/g)) {
          const r = document.createRange();
          r.setStart(n, m.index);
          r.setEnd(n, m.index + m[0].length);
          const lines = new Set([...r.getClientRects()].map((b) => Math.round(b.top)));
          if (lines.size > 1) out.push(m[0]);
        }
      }
      return out;
    });
    expect(split).toEqual([]);
    const head = await heading.boundingBox();
    const pause = await card(page, name).getByRole("button", { name: "Pause", exact: true }).boundingBox();
    expect(pause!.y).toBeGreaterThanOrEqual(head!.y + head!.height);
  }
});

test("a run's output keeps its indentation and long lines whole on desktop, at 14px or more", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the line-length check is the desktop card's");
  await openPage(page, "/schedules");
  const failing = card(page, FAILING);
  await failing.getByRole("button", { name: "Recent runs (2)" }).click();
  const out = failing.getByRole("article", { name: /^Run \d+$/ }).first().locator("pre");
  await expect(out).toBeVisible();
  expect(await out.evaluate((el) => (el as HTMLElement).innerText)).toBe(SCHEDULE_FAILED_TAIL);
  const style = await out.evaluate((el) => {
    const cs = getComputedStyle(el);
    const inner = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    return { ws: cs.whiteSpace, px: parseFloat(cs.fontSize), lines: Math.round(inner / parseFloat(cs.lineHeight)) };
  });
  expect(style.ws).toBe("pre-wrap");
  expect(style.px).toBeGreaterThanOrEqual(14);
  // Three lines of tail, the longest well over 72 characters: no line wraps on a desktop card.
  expect(style.lines).toBe(SCHEDULE_FAILED_TAIL.split("\n").length);
});

test("a job failing run after run raises a danger alert on /alerts", async ({ page }) => {
  await openPage(page, "/alerts");
  await expect(page.getByText(new RegExp(`scheduled job ${FAILING} has failed 2 runs in a row`))).toBeVisible();
});

test("a change made with the CLI shows on the open page without a reload", async ({ page }) => {
  await openPage(page, "/schedules");
  await expect(card(page, HEALTHY).getByText("enabled", { exact: true })).toBeVisible();
  execFileSync("bun", ["../cli/src/index.ts", "schedule", "pause", HEALTHY], { cwd: APP, env: cliEnv(), stdio: "ignore" });
  await expect(card(page, HEALTHY).getByText("paused", { exact: true })).toBeVisible({ timeout: 15_000 });
});

test("delete asks first, and confirming removes the job from the store", async ({ page }) => {
  await openPage(page, "/schedules");
  const failing = card(page, FAILING);
  await failing.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(failing.getByText(`Delete ${FAILING} and its run history? This cannot be undone.`)).toBeVisible();
  await save(page, () => failing.getByRole("button", { name: `Delete ${FAILING}`, exact: true }).click());
  await expect(card(page, FAILING)).toHaveCount(0);
  await expect(card(page, HEALTHY)).toBeVisible();
  expect(job(FAILING)).toBeUndefined();
});
