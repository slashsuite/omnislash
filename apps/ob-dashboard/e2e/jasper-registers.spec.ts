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
    await add.click();
    const title = page.getByRole("textbox", { name: "Title", exact: true });
    await expect(title).toBeFocused();
    const need = "Display the synthetic delivery window";
    await title.fill(need);
    await chip(/^Questions/).click();
    await expect(add).toHaveCount(0);
    await expect(title).toHaveCount(0);
    await chip(/^Requirements/).click();
    await expect(title).toHaveValue(need);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saved = page.getByText(need, { exact: true });
    await expect(saved).toBeVisible();
    for (const role of ["pm", "viewer"]) {
      if (role === "viewer") await signIn(fixture.viewer);
      await page.reload();
      await expect(chip(/^Requirements/)).toHaveAttribute("aria-pressed", "true");
      await expect(saved).toBeVisible();
      await expect(add).toHaveCount(role === "pm" ? 1 : 0);
      await expectNoSideScroll(page, page.viewportSize()!.width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ fullPage: true, path: join(tmpdir(), "register-shots", `${workspace}-${viewport}-${role}.png`) });
    }
    await chip(/^Readiness/).click();
    await expect(page).toHaveURL(path);
    await openPage(page, path + "#action-cost");
    await expect(page).toHaveURL(path + "#action-cost");
    await expect(page.locator(":target")).toBeInViewport();
    await openPage(page, path + "?register=unknown");
    await expect(chip(/^Readiness/)).toHaveAttribute("aria-pressed", "true");
  });
}
