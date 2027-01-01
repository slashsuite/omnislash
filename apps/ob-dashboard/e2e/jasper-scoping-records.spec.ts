import { execFileSync } from "node:child_process";
import { expect, test, type Locator } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} PM starts Scoping and reopens blocking records for staff`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "plans", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string; viewer: string; owner: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.pm);
    await openPage(page, `/projects/releases/${fixture.id}/scoping`);
    const trackerWarning = page.getByText(
      "The planning items of this initiative are not in one tracker project. Ask an administrator to correct this.",
      { exact: true },
    );
    await expect(trackerWarning).toHaveCount(0);
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
    async function target(control: Locator) {
      await expect(control).toBeVisible();
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expectNoSideScroll(page, page.viewportSize()!.width);
    }
    async function press(name: string) {
      await target(button(name));
      await button(name).click();
    }
    async function select(list: string, count: number) {
      const chip = button(new RegExp("^" + list + " " + count + "$"));
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true");
    }
    const privacy = page.getByRole("region", { name: "Product privacy" });
    const reminder = "Will the finished product collect, use, store or share personal information? If yes, add a POPIA requirement before real data is used.";
    async function capture(state: string, answer: string) {
      await expect(page.getByText(reminder, { exact: true })).toHaveCount(1);
      await expect(privacy.getByText("Current answer: " + answer)).toBeVisible();
      await expect(privacy).toBeInViewport({ ratio: 1 });
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.evaluate(async () => {
        await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime !== Infinity)
          .map(a => a.finished));
      });
      await page.screenshot({ scale: "css", animations: "disabled", path: info.outputPath("privacy-" + state + ".png") });
    }
    await select("Requirements", 0);
    await target(button("+ Add"));
    await expect(page.getByRole("region", { name: "Requirements" }).getByText(/complete/i)).toHaveCount(0);
    await capture("first", "Unanswered");
    const yes = privacy.getByRole("radio", { name: "Yes" });
    await yes.focus();
    await page.keyboard.press("Space");
    await expect(yes).toBeChecked();
    await expect(privacy.getByText("Unsaved answer: Yes")).toBeVisible();
    await capture("pending", "Unanswered");
    await page.keyboard.press("Tab");
    await expect(button("Save answer")).toBeFocused();
    await page.keyboard.press("Enter");
    await capture("yes", "Yes");
    await expect(privacy.getByText(/Unsaved answer/)).toHaveCount(0);
    await privacy.getByRole("radio", { name: "Unsure" }).check();
    await press("Save answer");
    await capture("changed", "Unsure");
    const records = [
      ["Scope", "Dispatch area"], ["Decisions", "Use local time"], ["Sign-off", "Verify labels"],
      ["Risks", "Late delivery"], ["Questions", "When to start"],
    ] as const;
    for (const [list, title] of records) {
      await select(list, 0);
      await press("+ Add");
      const form = page.getByRole("region", { name: "Scoping editor" });
      const input = form.getByLabel("Title");
      await target(input);
      await input.fill(title);
      if (list === "Scope") await target(form.getByLabel("Status"));
      else {
        await target(form.getByLabel("Owner"));
        await target(form.getByLabel("Due"));
        if (list === "Risks" || list === "Questions") await target(form.getByText("Blocking", { exact: true }));
      }
      await target(button("Cancel"));
      await press("Save");
      const row = button(new RegExp(title));
      await expect(row).toBeVisible();
      await expect(trackerWarning).toHaveCount(0);
      await row.click();
      await target(button("Edit"));
      if (list !== "Risks" && list !== "Questions") {
        await button("Close").click();
        continue;
      }
      const risk = list === "Risks";
      const resolve = risk ? "Resolve risk" : "Answer and close";
      await press(resolve);
      const text = page.getByLabel(risk ? "How was this risk resolved?" : "Answer", { exact: true });
      await target(text);
      await text.fill("After inspection");
      await press(resolve);
      await expect(row).toContainText("Closed");
      await row.click();
      await expect(page.getByText("After inspection")).toBeVisible();
      await press(risk ? "Reopen risk" : "Reopen question");
      await press("Reopen");
      await expect(row).toContainText("Blocking");
    }
    await signIn(fixture.viewer);
    await page.reload();
    await expect(page.locator("html[data-hydrated]")).toBeAttached();
    await select("Requirements", 0);
    await expect(privacy.getByRole("radio")).toHaveCount(0);
    await expect(button("Save answer")).toHaveCount(0);
    await expect(button("+ Add")).toHaveCount(0);
    await capture("readonly", "Unsure");
    for (const [list, title] of records) {
      await select(list, 1);
      await expect(button("+ Add")).toHaveCount(0);
      const row = button(new RegExp(title));
      if (list === "Risks" || list === "Questions") await expect(row).toContainText("Blocking");
      await row.click();
      await expect(button(/Edit|Resolve risk|Answer and close|Reopen/)).toHaveCount(0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await button("Close").click();
    }
  });
}
