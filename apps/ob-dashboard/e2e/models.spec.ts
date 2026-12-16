// OS-146: the Models page's happy paths, each from a reseeded store, against the built app (e2e/serve.ts). The CLI
// legs run the real `ob models` on the same store, so a save here is proved to be the server value every machine
// reads, and a CLI change is proved to show here.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expectNoSideScroll, openPage } from "./nav.ts";
import { cliEnv, SEED_SCRIPT } from "./world.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));

/** Arrange through the back door: model_routes back to SEED_ROUTES. */
function reseed(): void {
  execFileSync("bun", [SEED_SCRIPT], { cwd: APP, env: cliEnv() });
}

/** Run `ob models <args>` on the e2e store. */
function ob(...args: string[]): string {
  return execFileSync("bun", ["../cli/src/index.ts", "models", ...args], { cwd: APP, env: cliEnv(), encoding: "utf8" });
}

/** The server's stored model_routes, as `ob config get` reads it: what a save wrote, byte for byte. */
function stored(): unknown {
  return JSON.parse(
    execFileSync("bun", ["../cli/src/index.ts", "config", "get", "model_routes"], { cwd: APP, env: cliEnv(), encoding: "utf8" }),
  );
}

const row = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
const expand = (page: Page, name: string) => row(page, name).getByRole("button", { name: /Edit/ }).click();
const tab = (page: Page, name: string) => page.getByRole("tab", { name }).click();
async function save(page: Page) {
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  reseed();
  await openPage(page, "/models");
});

test("builder fallback effort and split survive reload", async ({ page }, info) => {
  const name = "builder row 3";
  await expand(page, name);
  await page.getByLabel("Add a model to builder row 3").click();
  await page.getByLabel("Effort for model 2 for builder row 3").selectOption("low");
  await page.getByLabel("Split builder row 3 at").fill("9");
  await page.getByRole("button", { name: "Split builder row 3" }).click();
  await expect(row(page, "builder row 4")).toContainText("Score 9–10");
  await expectNoSideScroll(page, page.viewportSize()!.width);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath("expanded.png"), fullPage: true });
  await save(page);
  await openPage(page, "/models");
  await expand(page, "builder row 4");
  await expect(page.getByLabel("Effort for model 2 for builder row 4")).toHaveValue("low");
  await expect(page.getByLabel("Effort for model 1 for builder row 4")).toHaveValue("high");
  await expand(page, name);
  await page.getByLabel("Merge builder row 3 with next").click();
  await save(page);
  await expect(row(page, "builder row 4")).toHaveCount(0);
  await page.getByRole("button", { name: "Unset builder ranges" }).click();
  await save(page);
  await expect(page.getByRole("button", { name: "Unset builder ranges" })).toHaveCount(0);
});

test("a server job keeps its bare id and host overrides stay separate", async ({ page }) => {
  await openPage(page, "/models?profile=alt");
  await tab(page, "Background jobs");
  await expect(row(page, "job.nightly")).toContainText("claude-sonnet-5-5");
  await expect(row(page, "sweep.first")).toContainText("Local override on this host · local-sweeper");
  await expand(page, "job.nightly");
  await page.getByLabel("Add a model to job.nightly").click();
  await page.getByLabel("Effort for model 2 for job.nightly").selectOption("high");
  await save(page);
  const saved = JSON.parse(ob("show", "--json"));
  expect(saved.routes.find((r: { route: string }) => r.route === "job.nightly").chain).toEqual([
    "claude-sonnet-5-5",
    "claudeAgent:claude-opus-5-5",
  ]);
  expect(JSON.stringify(stored())).not.toContain("local-sweeper");
  await openPage(page, "/models");
  await tab(page, "Background jobs");
  await expect(row(page, "job.nightly")).toContainText("claudeAgent:claude-opus-5-5 · high");
});

test("add a reader and assign it to a new code review range", async ({ page }) => {
  await tab(page, "Code reviews");
  await page.getByLabel("New reader name").fill("haiku");
  await page.getByLabel("New reader model").selectOption("claudeAgent:claude-haiku-5-5");
  await page.getByRole("button", { name: "Add reader" }).click();
  await expand(page, "haiku");
  await page.getByLabel("Fallback for haiku").selectOption("opus");
  await expand(page, "review row 3");
  await page.getByLabel("Split review row 3 at").fill("9");
  await page.getByRole("button", { name: "Split review row 3" }).click();
  await expand(page, "review row 4");
  await page.getByLabel("haiku on review row 4").check();
  await expectNoSideScroll(page, page.viewportSize()!.width);
  await save(page);
  await openPage(page, "/models");
  await tab(page, "Code reviews");
  await expect(row(page, "review row 4")).toContainText("haiku · claudeAgent:claude-haiku-5-5 → opus");
  await expand(page, "review row 4");
  await page.getByLabel("haiku on review row 4").uncheck();
  await expand(page, "haiku");
  await row(page, "haiku").getByRole("button", { name: "Remove reader" }).click();
  await save(page);
  await expect(row(page, "haiku")).toHaveCount(0);
});

test("a changed active selection refuses the draft", async ({ page }) => {
  await tab(page, "Ticket review");
  await expand(page, "reviewer");
  await page.getByLabel("Effort for model 1 for reviewer").selectOption("high");
  ob("use", "alt");
  const before = stored();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("alert")).toContainText("active server configuration changed");
  await expect(page.getByLabel("Effort for model 1 for reviewer")).toHaveValue("high");
  expect(stored()).toEqual(before);
});
