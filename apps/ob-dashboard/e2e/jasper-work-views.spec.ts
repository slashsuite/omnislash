import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} release work follows questions and risks from Tasks to Timeline`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "overlap", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string };
    await context.addCookies([{ name: "jasper_session", value: fixture.pm, url: BASE_URL, httpOnly: true }]);
    const path = `/projects/releases/${fixture.id}/scoping?section=work`;
    await openPage(page, path);
    const work = page.getByRole("region", { name: "Release work" });
    async function capture(state: string) {
      await expectNoSideScroll(page, page.viewportSize()!.width);
      expect(await work.evaluate(el => [el, ...el.querySelectorAll("*")].filter(node =>
        node.clientWidth && node.scrollWidth > node.clientWidth + 1).map(node => node.tagName))).toEqual([]);
      await work.screenshot({ path: join(tmpdir(), "release-work-shots", `${workspace}-${viewport}-${state}.png`) });
    }
    await expect(work).toContainText("No questions or risks");
    await capture("empty");
    const editor = page.getByRole("region", { name: "Scoping editor" });
    for (const [kind, title, due] of [
      ["question", "Confirm the pilot window", "2027-01-12"],
      ["risk", "Supplier lead time", ""],
    ] as const) {
      await page.getByRole("tab", { name: "Checks" }).click();
      await editor.getByLabel("Planning record").selectOption({ label: "New " + kind });
      await editor.getByRole("button", { name: "Add " + kind }).click();
      await editor.getByLabel("Title").fill(title);
      await editor.getByLabel("Owner").fill("Morgan");
      if (due) await editor.getByLabel("Due").fill(due);
      await editor.getByRole("button", { name: "Save" }).click();
      await expect(editor.getByRole("button", { name: "Save" })).toBeHidden();
      await page.getByRole("tab", { name: /Release work/ }).click();
      await expect(work.getByText(title)).toBeVisible();
    }
    await capture("tasks");
    await work.getByRole("button", { name: "Timeline" }).press("Enter");
    await expect(work.getByRole("heading", { name: "2027-01-12" })).toBeVisible();
    await expect(work.getByRole("heading", { name: "Undated" })).toBeVisible();
    await expect(page).toHaveURL(path);
    await capture("timeline");
  });
}
