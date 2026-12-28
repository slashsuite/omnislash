import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, cliEnv, SEED_SCRIPT } from "./world.ts";

test.beforeAll(() => {
  execFileSync("bun", [SEED_SCRIPT, "jasper"], { env: cliEnv() });
});

for (const [workspace, key] of [["live", "PRJ-14"], ["test", "TEST-1"]] as const) {
  for (const area of ["intake", "scoping"]) {
    test(`${workspace} ${area} shows who can clear every open check after reload`, async ({ page, context }, info) => {
      const phone = info.project.name === "phone";
      const width = phone ? 390 : 1440;
      await page.setViewportSize({ width, height: phone ? 844 : 900 });
      await context.addCookies([{ name: "jasper_session", value: "manager@example.test", url: BASE_URL, httpOnly: true }]);
      await openPage(page, `/projects/releases/${key}/R1/${area}`);
      await page.reload();
      await expect(page.locator("html[data-hydrated]")).toBeAttached();
      const heading = page.getByRole("heading", { name: area === "intake" ? "Intake review" : "Freeze readiness" });
      const section = page.locator("section").filter({ has: heading });
      const rows = section.getByRole("listitem");
      await expect(rows).toHaveCount(area === "intake" ? 4 : 13);
      const actors: string[] = [];
      for (const row of await rows.all()) {
        const line = row.getByText(/^Waiting on:/);
        if (area === "scoping" && await row.getByText("Questions, risks and sources").count()) {
          await expect(row.getByText("None recorded")).toBeVisible();
          await expect(row.getByText("No questions or risks are recorded.")).toBeVisible();
          await expect(line).toHaveCount(0);
          continue;
        }
        if (await row.getByText(/^(Pass|Passed)$/).count()) {
          await expect(line).toHaveCount(0);
          continue;
        }
        await expect(row.getByText(/^(Pending|Not recorded)$/)).toBeVisible();
        await expect(line).toHaveCSS("font-size", "14px");
        actors.push((await line.innerText()).replace("Waiting on: ", ""));
      }
      const groups = ["PM", "Architect", "Sponsor", "Business owner", "CEO", "IO", "Requester", "Evidence owner"]
        .filter(role => actors.includes(role)).map(role => role + " " + actors.filter(a => a === role).length);
      expect(actors.length).toBeGreaterThan(1);
      if (area === "intake") expect(actors).toEqual(["Requester", "PM", "Sponsor", "PM"]);
      await expect(page.getByText(actors.length + " checks open: " + groups.join(", "), { exact: true })).toBeVisible();
      await expect(section).not.toContainText("Not recorded in Jasper yet");
      await expectNoSideScroll(page, width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(tmpdir(), "check-action-shots", `${workspace}-${area}-${info.project.name}.png`), fullPage: true, scale: "css" });
      if (area === "scoping" && workspace === "test") {
        await openPage(page, `/projects/releases/${key}/R1/gate`);
        await expect(page.getByText("None recorded", { exact: true })).toBeVisible();
        await expect(page.getByText("No questions or risks are recorded.")).toBeVisible();
        await expectNoSideScroll(page, width);
      }
    });
  }
}

test("the PM can follow missing requirements from the gate preview to the first requirement", async ({ page, context }, info) => {
  const { id, pm } = JSON.parse(execFileSync("bun", [SEED_SCRIPT, "plans", "test"], { env: cliEnv(), encoding: "utf8" }));
  const width = info.project.name === "phone" ? 390 : 1440;
  await page.setViewportSize({ width, height: 844 });
  await context.addCookies([{ name: "jasper_session", value: pm, url: BASE_URL, httpOnly: true }]);
  await openPage(page, `/projects/releases/${id}/gate`);
  const row = (label: string) => page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
  for (const area of ["gate", "scoping"]) {
    if (area === "scoping") await page.getByRole("link", { name: "Open Scoping" }).click();
    for (const label of ["Scope", "Acceptance criteria", "Coverage", "POPIA"]) {
      await expect(row(label).getByText("Not recorded", { exact: true })).toBeVisible();
      await expect(row(label).getByText("Pass", { exact: true })).toHaveCount(0);
    }
    await expectNoSideScroll(page, width);
  }
  const acceptance = row("Acceptance criteria");
  await acceptance.getByText("1 gap", { exact: true }).click();
  await expect(acceptance.getByText("No requirements")).toBeVisible();
  await acceptance.getByRole("button", { name: "Add the first requirement." }).click();
  await expect(page.getByRole("button", { name: /^Requirements/ })).toHaveAttribute("aria-pressed", "true");
});
