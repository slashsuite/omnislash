import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, SEED_SCRIPT, cliEnv } from "./world.ts";

for (const workspace of ["live", "test"]) {
  test(`${workspace} PM adds a requirement and staff reopen the register`, async ({ page, context }, info) => {
    const viewport = info.project.name;
    await page.setViewportSize(viewport === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "overlap", workspace], {
      env: cliEnv(), encoding: "utf8",
    })) as { id: string; pm: string; viewer: string };
    const signIn = (value: string) => context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    await signIn(fixture.pm);
    const path = `/projects/releases/${fixture.id}/scoping`;
    const chip = (name: RegExp) => page.getByRole("navigation", { name: "Scoping registers" }).getByRole("button", { name });
    await openPage(page, path);
    await expect(page).toHaveURL(path);
    await expect(page.getByRole("button", { name: "Freeze the package" })).toBeDisabled();
    await chip(/^Requirements/).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(path + "?register=requirements");
    await chip(/^Risks/).click();
    await page.goBack();
    await expect(chip(/^Requirements/)).toHaveAttribute("aria-pressed", "true");
    await page.goForward();
    await expect(chip(/^Risks/)).toHaveAttribute("aria-pressed", "true");
    await chip(/^Requirements/).click();
    const add = page.getByRole("button", { name: "+ Add", exact: true });
    const capture = async (state: string) => {
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.screenshot({ scale: "css", animations: "disabled", path: join(tmpdir(), "register-shots", `${workspace}-${viewport}-${state}.png`) });
    };
    await expect(page.getByText("No entries yet")).toBeVisible();
    await capture("empty");
    await add.click();
    const title = page.getByRole("textbox", { name: "Title", exact: true });
    await expect(title).toBeFocused();
    const need = "Display the synthetic delivery window";
    await title.fill(need);
    await page.getByRole("textbox", { name: "Owner" }).fill("Dispatch");
    await chip(/^Questions/).click();
    await expect(add).toHaveCount(0);
    await expect(title).toHaveCount(0);
    await chip(/^Requirements/).click();
    await expect(title).toHaveValue(need);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const trigger = page.getByRole("button", { name: new RegExp(need) });
    await expect(trigger).toBeVisible();
    const list = page.getByRole("region", { name: "Requirements" });
    for (const field of [add, list.getByRole("searchbox"), list.getByLabel("Priority"), list.getByLabel("Owner"), list.getByRole("button", { name: "Clear filters" })]) {
      await expect(field).toHaveCSS("height", "44px");
    }
    if (viewport === "desktop") {
      const tops = await chip(/./).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
      expect(new Set(tops).size).toBe(1);
      const bounds = await trigger.evaluate(node => ({ top: node.getBoundingClientRect().top + window.scrollY, height: node.getBoundingClientRect().height }));
      expect(bounds.top).toBeLessThanOrEqual(480);
      expect(bounds.height).toBeLessThanOrEqual(42);
    }
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: new RegExp(need) });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await capture("details");
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Edit" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await dialog.getByRole("button", { name: "Edit" }).click();
    await expect(title).toBeFocused();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await capture("edit");
    const updated = "Show delivery window on receipts";
    await title.fill(updated);
    for (let attempt = 0; attempt < 2; attempt++) {
      page.once("dialog", prompt => prompt.dismiss());
      await page.keyboard.press("Escape");
      await expect(title).toHaveValue(updated);
      await expect(dialog).toBeVisible();
    }
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    const saved = page.getByText(updated, { exact: true });
    await expect(saved).toBeVisible();
    await chip(/^Questions/).click();
    await add.click();
    await title.fill("Which time zone?");
    await expect(page.getByLabel("Blocking", { exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const question = page.getByRole("button", { name: /Which time zone/ });
    await question.click();
    const answer = page.getByRole("button", { name: "Answer and close" });
    await expect(answer).toBeVisible();
    await capture("question");
    await answer.click();
    const field = page.getByRole("textbox", { name: "Answer" });
    await expect(field).toBeFocused();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await answer.click();
    await field.fill("Use the delivery address.");
    await capture("answer");
    await answer.click();
    await expect(question).toContainText("Closed");
    await chip(/^Requirements/).click();
    await expect(saved).toBeVisible();
    for (const role of ["pm", "viewer"]) {
      if (role === "viewer") await signIn(fixture.viewer);
      await page.reload();
      await expect(chip(/^Requirements/)).toHaveAttribute("aria-pressed", "true");
      await expect(saved).toBeVisible();
      await expect(add).toHaveCount(role === "pm" ? 1 : 0);
      const row = page.getByRole("button", { name: new RegExp(updated) });
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await row.click();
      const details = page.getByRole("dialog", { name: new RegExp(updated) });
      await expect(details).toBeVisible();
      await expect(details.getByRole("button", { name: "Edit" })).toHaveCount(role === "pm" ? 1 : 0);
      await page.keyboard.press("Escape");
      await expect(row).toBeFocused();
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "register-shots", `${workspace}-${viewport}-${role}.png`) });
    }
    await chip(/^Questions/).click();
    await question.click();
    await expect(page.getByText("Use the delivery address.")).toBeVisible();
    await expect(answer).toHaveCount(0);
    await page.keyboard.press("Escape");
    for (const [name, text] of [[/^Decisions/, "Use local delivery times"], [/^Sign-off/, "Confirm the delivery window"]] as const) {
      await chip(name).click();
      const entry = page.getByText(text);
      await entry.scrollIntoViewIfNeeded();
      await capture(text);
    }
    await chip(/^Readiness/).click();
    await page.getByRole("button", { name: "Freeze the package" }).scrollIntoViewIfNeeded();
    await capture("freeze");
    await expect(page).toHaveURL(path);
    await openPage(page, path + "#action-cost");
    await expect(page).toHaveURL(path + "#action-cost");
    await expect(page.locator(":target")).toBeInViewport();
    await openPage(page, path + "?register=unknown&section=unknown");
    await expect(page.getByRole("tabpanel", { name: "Checks" })).toBeVisible();
    await expect(chip(/^Readiness/)).toHaveAttribute("aria-pressed", "true");
  });
}

test("readiness tabs preserve both drafts across history, hidden matches and registers", async ({ page, context }, info) => {
  await page.setViewportSize(info.project.name === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "overlap", "live"], {
    env: cliEnv(), encoding: "utf8",
  })) as { id: string; pm: string };
  await context.addCookies([{ name: "jasper_session", value: fixture.pm, url: BASE_URL, httpOnly: true }]);
  const path = `/projects/releases/${fixture.id}/scoping`;
  await openPage(page, path);
  const tab = (name: string) => page.getByRole("tab", { name });
  async function selected(name: string, section: string) {
    await expect(tab(name)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name })).toBeVisible();
    await expect(page).toHaveURL(path + (section ? "?section=" + section : ""));
    await expectNoSideScroll(page, page.viewportSize()!.width);
  }
  await selected("Checks", "");
  const questions = page.getByRole("button", { name: /^Questions/ });
  const readiness = page.getByRole("button", { name: /^Readiness/ });
  await questions.click();
  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Which delivery window?");
  await readiness.click();
  await tab("Team measures").click();
  await selected("Team measures", "measures");
  await page.getByRole("button", { name: "Add definition" }).click();
  const register = page.getByLabel("Register", { exact: true });
  await register.fill("Deliveries");
  for (const [name, section] of [
    ["PM overlap", "overlap"], ["Cost estimate", "cost"],
    ["Rollout conditions", "conditions"], ["Plans", "plans"],
  ] as const) {
    await tab(name).click();
    await selected(name, section);
  }
  await page.goBack();
  await selected("Rollout conditions", "conditions");
  await page.evaluate(() => { location.hash = "action-cost"; });
  await selected("Checks", "");
  await expect(page.getByText(/Resume your draft in Questions/)).toBeVisible();
  await page.getByRole("tabpanel", { name: "Team measures", includeHidden: true }).dispatchEvent("beforematch");
  await selected("Team measures", "measures");
  await expect(register).toHaveValue("Deliveries");
  const chips = page.getByRole("navigation", { name: "Scoping registers" });
  await chips.getByRole("button", { name: /^Risks/ }).click();
  await expect(page).toHaveURL(path + "?register=risks");
  await chips.getByRole("button", { name: /^Readiness/ }).click();
  await selected("Checks", "");
  await questions.click();
  await expect(title).toHaveValue("Which delivery window?");
  await readiness.click();
  await tab("Team measures").click();
  await selected("Team measures", "measures");
  await expect(register).toHaveValue("Deliveries");
  await page.reload();
  await selected("Team measures", "measures");
  await openPage(page, path + "?section=cost#action-cost");
  await expect(tab("Checks")).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(path + "#action-cost");
  await expect(page.locator(":target")).toBeInViewport();
});

test("a check opens the place that fixes it and the chips stay on one line", async ({ page, context }, info) => {
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const fixture = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "overlap", "live"], {
    env: cliEnv(), encoding: "utf8",
  })) as { id: string; pm: string };
  await context.addCookies([{ name: "jasper_session", value: fixture.pm, url: BASE_URL, httpOnly: true }]);
  const path = `/projects/releases/${fixture.id}/scoping`;
  await openPage(page, path);
  const chips = page.getByRole("navigation", { name: "Scoping registers" });
  const tops = await chips.getByRole("button").evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  const first = page.getByRole("region", { name: "Freeze readiness" }).getByRole("listitem").first();
  expect((await first.boundingBox())!.y).toBeLessThanOrEqual(phone ? 610 : 430);
  await expectNoSideScroll(page, page.viewportSize()!.width);
  await page.getByRole("button", { name: "Record the fallback and incident plans." }).click();
  await expect(page).toHaveURL(path + "?section=plans");
  const plans = page.getByRole("tab", { name: "Plans" });
  await expect(plans).toBeFocused();
  await expect(plans).toBeInViewport({ ratio: 0.95 });
  await openPage(page, path + "?register=signoffs");
  await expect(chips.getByRole("button", { name: /^Sign-off/ })).toBeInViewport({ ratio: 0.95 });
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expectNoSideScroll(page, page.viewportSize()!.width);
});
