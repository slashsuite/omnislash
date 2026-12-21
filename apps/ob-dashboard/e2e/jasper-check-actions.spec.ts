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
      const heading = page.getByRole("heading", { name: area === "intake" ? "Sponsor review" : "Freeze readiness" });
      const section = page.locator("section").filter({ has: heading });
      const rows = section.getByRole("listitem");
      await expect(rows).toHaveCount(area === "intake" ? 5 : 13);
      const actors: string[] = [];
      for (const row of await rows.all()) {
        const line = row.getByText(/^Waiting on:/);
        if (await row.getByText(/^(Pass|Passed)$/).count()) {
          await expect(line).toHaveCount(0);
          continue;
        }
        await expect(row.getByText(/^(Pending|Fail|Not recorded)$/)).toBeVisible();
        await expect(line).toHaveCSS("font-size", "14px");
        actors.push((await line.innerText()).replace("Waiting on: ", ""));
      }
      const groups = ["PM", "Architect", "Sponsor", "Business owner", "CEO", "IO", "Requester", "Evidence owner"]
        .filter(role => actors.includes(role)).map(role => role + " " + actors.filter(a => a === role).length);
      expect(actors.length).toBeGreaterThan(1);
      if (area === "intake") expect(actors).toEqual(["Requester", "PM", "Sponsor", "PM"]);
      await expect(section.getByText(actors.length + " checks open: " + groups.join(", "), { exact: true })).toBeVisible();
      await expect(section).not.toContainText("Not recorded in Jasper yet");
      await expectNoSideScroll(page, width);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(tmpdir(), "check-action-shots", `${workspace}-${area}-${info.project.name}.png`), fullPage: true, scale: "css" });
    });
  }
}
