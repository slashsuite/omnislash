import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { backup, DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, DB_PATH } from "./world.ts";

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

test("compose, preview and revise Markdown answers in both workspaces", async ({ page, context }, info) => {
  const shots = mkdtempSync(`${tmpdir()}/request-markdown-`);
  const phone = info.project.name === "phone";
  const width = phone ? 390 : 1440;
  await page.setViewportSize({ width, height: phone ? 844 : 900 });
  await context.addCookies([{ name: "jasper_session", value: "intake-token", url: BASE_URL, httpOnly: true }]);
  const topics = {
    "What goes wrong": "problem", "Who handles it": "people and tools",
    "How will you know": "success", "Give an example": "safe example",
  };
  const labels = Object.keys(topics);
  const main = page.getByRole("main");
  const long = "stock".repeat(50);
  function answer(label: string, version: number) {
    return `- *${label} ${version}* [guide](https://example.test/guide)
- [x] Counted

[bad](javascript:alert) ![sample](https://example.test/sample.png)

Literal <script>window.ran = true</script>` + (label === labels[0] ? `

${long}

    ${long}

| Item | Count |
| --- | --- |
| ${long} | 2 |` : "");
  }
  const external: string[] = [];
  await page.route("https://example.test/**", route => {
    external.push(route.request().url());
    return route.abort();
  });
  async function formatted(version: number) {
    for (const label of labels) {
      const item = main.getByRole("listitem").filter({ hasText: `${label} ${version}` });
      await expect(item.getByRole("emphasis")).toHaveText(`${label} ${version}`);
      await expect(item.getByRole("link", { name: "guide" })).toHaveAttribute("href", "https://example.test/guide");
    }
    await expect(main.getByRole("checkbox", { checked: true })).toHaveCount(4);
    await expect(main.getByText("bad", { exact: true })).toHaveCount(4);
    for (const bad of await main.getByText("bad", { exact: true }).all()) {
      await expect(bad).toHaveAttribute("href", "");
    }
    await expect(main.getByText("Literal <script>window.ran = true</script>", { exact: true })).toHaveCount(4);
    expect(await page.evaluate(() => Reflect.get(window, "ran"))).toBeUndefined();
    expect(external).toEqual([]);
    await expectNoSideScroll(page, width);
  }
  for (const prefix of ["PRJ", "TEST"]) {
    await openPage(page, prefix === "PRJ" ? "/projects/requests/new" : "/projects/test/requests/new");
    await main.getByLabel("Title").fill(`Stock Markdown ${prefix} ${width}`);
    await main.getByLabel("Business").fill("Warehouse");
    await main.getByLabel("About how many").fill("Daily");
    for (const version of [1, 2]) {
      for (const [label, topic] of Object.entries(topics)) {
        const editor = main.getByRole("textbox", { name: new RegExp(label) });
        await editor.fill(answer(label, version));
        await main.getByRole("button", { name: "Preview " + topic }).click();
        await expect(editor).toHaveValue(answer(label, version));
      }
      await formatted(version);
      const capture = (view: string) => page.screenshot({
        fullPage: true, scale: "css", path: `${shots}/${prefix}-${width}-${version}-${view}.png`,
      });
      await capture("preview");
      const saved = page.waitForResponse(response =>
        new URL(response.url()).pathname.startsWith("/_serverFn/") && response.request().method() === "POST");
      await main.getByRole("button", { name: "Save", exact: true }).click();
      expect((await saved).ok()).toBe(true);
      await expect(page).toHaveURL(new RegExp(`/projects/releases/${prefix}-[0-9]+/R1/intake$`));
      const edit = main.getByRole("button", { name: "Edit", exact: true });
      await expect(edit).toBeVisible();
      await formatted(version);
      await capture("saved");
      await edit.click();
      for (const label of labels) {
        await expect(main.getByRole("textbox", { name: new RegExp(label) })).toHaveValue(answer(label, version));
      }
      await expectNoSideScroll(page, width);
    }
  }
});
