import { execFileSync } from "node:child_process";
import { backup, DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, DB_PATH, cliEnv, SEED_SCRIPT } from "./world.ts";

// Preserve the other serial specs' fixtures, including their project numbering.
async function copyStore(from: string, to: string) {
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    await backup(db, to);
  } finally {
    db.close();
  }
}

test.beforeEach(async () => copyStore(DB_PATH, test.info().outputPath("before.sqlite")));
test.afterEach(async () => copyStore(test.info().outputPath("before.sqlite"), DB_PATH));

for (const workspace of ["test", "live"]) {
  test(`${workspace} request reaches discovery after POPIA review`, async ({ page, context }, info) => {
    const width = info.project.name === "phone" ? 390 : 1440;
    await page.setViewportSize({ width, height: 844 });
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await signIn("intake-token");
    await openPage(page, workspace === "test" ? "/projects/test/requests/new" : "/projects/requests/new");
    await page.getByLabel("Title").fill("Packing labels");
    await page.getByLabel("Business").fill("Shipping");
    await page.getByLabel("About how many").fill("Daily");
    for (const label of ["What goes wrong", "Who handles it", "How will you know", "Give an example"])
      await page.getByRole("textbox", { name: new RegExp(label) }).fill("Clerks count boxes");
    await button("Save").click();
    await expect(page).toHaveURL(/\/R1\/intake$/);
    const intake = new URL(page.url()).pathname;
    const key = intake.split("/")[3]!;
    execFileSync("bun", [SEED_SCRIPT, "reviewers", key], { env: cliEnv() });
    const visit = async (role: string, path: string) => {
      await signIn("review-" + role + "-" + key.toLowerCase());
      await openPage(page, path);
    };
    await visit("pm", intake);
    await page.getByLabel("Check date").fill("2026-12-01");
    await page.getByLabel("Due date", { exact: true }).fill("2026-12-15");
    await button("Record overlap check").click();
    await expect(page.getByLabel("Match key")).toBeVisible();
    await page.getByRole("link", { name: "Open POPIA items" }).click();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    for (const name of [/Accountability/, /Processing limitation/]) await page.getByRole("checkbox", { name }).check();
    await button("Save discovery items").click();
    await expect(page.getByText("0 of 2 discovery items decided")).toBeVisible();
    await expectNoSideScroll(page, width);
    const card = (name: RegExp) => page.getByRole("article", { name });
    const first = card(/Accountability/);
    await first.getByLabel("Evidence title").fill("Review log");
    await first.getByLabel("Evidence note").fill("Reviewed by shipping");
    await first.getByRole("button", { name: "Save record" }).click();
    await expect(first.getByText("Waiting for IO")).toBeVisible();
    const exclude = async (name: RegExp) => {
      const item = card(name);
      await item.getByLabel("Does not apply").check();
      await item.getByLabel("Reason").fill("Only box counts");
      await item.getByRole("button", { name: "Save record" }).click();
      await expect(item.getByText("Waiting for IO")).toBeVisible();
    };
    await exclude(/Processing limitation/);
    const popia = new URL(page.url()).pathname;
    await visit("io", popia);
    await button("Clear").click();
    await expect(first.getByText("Cleared")).toBeVisible();
    await button("Exempt").click();
    await expect(page.getByText("2 of 2 discovery items decided")).toBeVisible();
    await expectNoSideScroll(page, width);
    await visit("sponsor", intake);
    await expect(button("Start discovery")).toBeDisabled();
    await page.getByLabel("Discovery budget").fill("Two days");
    await button("Save budget").click();
    await expect(button("Start discovery")).toBeEnabled();
    await button("Start discovery").click();
    await expect(page.getByText(/Stage 2 of 7/)).toBeVisible();
    await visit("pm", popia);
    await exclude(/Purpose and retention/);
  });
}
