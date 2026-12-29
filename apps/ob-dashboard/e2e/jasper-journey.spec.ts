import { execFileSync } from "node:child_process";
import { backup, DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { devices, expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { expectNoSideScroll, openPage } from "./nav.ts";
import { BASE_URL, DB_PATH, E2E_DIR, cliEnv, SEED_SCRIPT } from "./world.ts";

async function copyStore(from: string, to: string) {
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    await backup(db, to);
  } finally {
    db.close();
  }
}

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true });
const click = (root: Page | Locator, name: string) => button(root, name).click();
const visible = (root: Page | Locator, text: string | RegExp) => expect(root.getByText(text, { exact: true })).toBeVisible();
async function fill(root: Page | Locator, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) await root.getByLabel(name, { exact: true }).fill(value);
}

async function exclude(item: Locator) {
  await item.getByLabel("Does not apply").check();
  await item.getByLabel("Reason").fill("Only box counts");
  await click(item, "Save record");
  await visible(item, "Waiting for IO");
}

test("Test request reaches approved scope after a send back and a refused package", async ({ browser }, info) => {
  // Three runs per device took 26.7–27.2s on desktop and 25.3–25.4s on phone.
  test.setTimeout(55_000);
  const now = Date.now();
  const date = (offset: number) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const today = date(0), due = date(30);
  const width = info.project.name === "phone" ? 390 : 1440;
  // Keep the full hex test ID unique without putting long numbers in screened text or email.
  const id = info.testId.replace(/\d/g, digit => "ghijklmnop"[Number(digit)]!);
  const seed = (command: string, ...args: string[]) => execFileSync("bun", [SEED_SCRIPT, command, id, ...args],
    { env: cliEnv(), encoding: "utf8" });
  const contexts: BrowserContext[] = [];
  async function person(value: string) {
    const context = await browser.newContext({ ...devices[width === 390 ? "iPhone 15" : "Desktop Chrome"], baseURL: BASE_URL, viewport: { width, height: 844 } });
    contexts.push(context);
    await context.addCookies([{ name: "jasper_session", value, url: BASE_URL, httpOnly: true }]);
    return context.newPage();
  }
  const before = join(E2E_DIR, "before-journey.sqlite");
  await copyStore(DB_PATH, before);
  try {
    const tokens = JSON.parse(seed("journey-people"));
    const manager = await person(tokens.Manager);
    const owner = await person(tokens.Owner);
    const officer = await person(tokens.Officer);
    const key = await test.step("1 Manager saves a new Test request", async () => {
      await openPage(manager, "/projects/test/requests/new");
      await expectNoSideScroll(manager, width);
      await expect(manager.getByLabel("Title")).toBeEmpty();
      await manager.getByLabel("Title").fill("Box counts " + id);
      await manager.getByLabel("Business").fill("Shipping");
      await manager.getByLabel("About how many").fill("Daily");
      await manager.getByLabel("Time per item").fill("Six minutes");
      for (const label of ["What goes wrong", "Who handles it", "How will you know", "Give an example"])
        await manager.getByRole("textbox", { name: new RegExp(label) }).fill("Clerks count boxes");
      await click(manager, "Save");
      await expect(manager).toHaveURL(/\/projects\/releases\/TEST-\d+\/R1\/intake$/);
      return new URL(manager.url()).pathname.split("/")[3]!;
    });
    seed("journey-roles", key);
    const visit = (page: Page, path: string) => openPage(page, `/projects/releases/${key}/R1/${path}`);
    await test.step("2 Owner sends back the first version", async () => {
      await visit(owner, "intake");
      await owner.getByLabel("Reason (required to send back or reject)").fill("Explain the counting error");
      await click(owner, "Send back");
      await visible(owner, "Version 1 · Send back");
      await visible(owner, "Explain the counting error");
      await visible(owner, "Waiting for the requester to edit and save a new version.");
      await expect(button(owner, "Start discovery")).toHaveCount(0);
      await expectNoSideScroll(owner, width);
    });
    await test.step("3 Manager corrects the problem and reopens review", async () => {
      await visit(manager, "intake");
      await click(manager, "Edit");
      await manager.getByRole("textbox", { name: /What goes wrong/ }).fill("Boxes are counted twice");
      await click(manager, "Save");
      await visible(manager, "Boxes are counted twice");
      await visit(owner, "intake");
      await expect(button(owner, "Start discovery")).toBeDisabled();
    });
    await test.step("4 Manager records the overlap check", async () => {
      await visit(manager, "intake");
      await fill(manager, { "Check date": today, "Due date": due });
      await click(manager, "Record overlap check");
      await visible(manager, new RegExp("on " + today + " · Due " + due));
    });
    await test.step("5 Manager submits two discovery items", async () => {
      await visit(manager, "popia");
      for (const name of [/Accountability/, /Processing limitation/]) await manager.getByRole("checkbox", { name }).check();
      await click(manager, "Save discovery items");
      await visible(manager, "0 of 2 discovery items decided");
      const first = manager.getByRole("article", { name: /Accountability/ });
      await fill(first, { "Evidence title": "Review log", "Evidence note": "Reviewed by shipping" });
      await click(first, "Save record");
      await visible(first, "Waiting for IO");
      await exclude(manager.getByRole("article", { name: /Processing limitation/ }));
      await expectNoSideScroll(manager, width);
    });
    await test.step("6 Officer clears the evidence and exempts the other item", async () => {
      await visit(officer, "popia");
      await click(officer, "Clear");
      await visible(officer, "Cleared");
      await click(officer, "Exempt");
      await visible(officer, "2 of 2 discovery items decided");
    });
    await test.step("7 Owner funds and starts discovery", async () => {
      await visit(owner, "intake");
      await owner.getByLabel("Discovery budget").fill("Two days");
      await click(owner, "Save budget");
      await expect(button(owner, "Start discovery")).toBeEnabled();
      await click(owner, "Start discovery");
      await visible(owner, /Stage 2 of 7/);
    });
    await test.step("8 Manager saves process evidence", async () => {
      await visit(manager, "current-process");
      await click(manager, "Edit evidence");
      await click(manager, "Add step");
      await click(manager, "Add field");
      await fill(manager, { "Step 1": "Count boxes", "Who does it 1": "Clerk", "Field name 1": "Quantity",
        "Current location 1": "Ledger", "True source 1": "Manifest", "Planned handling 1": "Sum daily" });
      for (const label of ["No exceptions", "No handoffs"]) await manager.getByLabel(label).check();
      await click(manager, "Save evidence");
      await expect(button(manager, "Edit evidence")).toBeVisible();
      await manager.reload();
      await expect(manager.getByRole("list", { name: "Recorded steps" })).toContainText("Count boxes");
      await expectNoSideScroll(manager, width);
    });
    await test.step("9 Owner validates process and data map", async () => {
      await visit(owner, "current-process");
      await click(owner, "Validate process");
      await visible(owner, /Process owner · Validated by Owner/);
      await click(owner, "Validate data map");
      await visible(owner, /Data owner · Validated by Owner/);
    });
    await test.step("10 Manager records SR-1", async () => {
      await visit(manager, "current-process");
      await click(manager, "Record SR-1");
      await visible(manager, /^Next · .*Information officer.*approve SR-1/i);
    });
    await test.step("11 Officer approves SR-1", async () => {
      await visit(officer, "current-process");
      await click(officer, "Approve SR-1");
      await visible(officer, /^Approved \d{4}-\d\d-\d\d/);
    });
    await test.step("12 Manager collects totals and signs the baseline", async () => {
      await visit(manager, "current-process");
      await click(manager, "Start collection today");
      await visible(manager, /^First collection /);
      const totals = manager.getByRole("form", { name: "Team totals" });
      await fill(totals, { Cases: "60", "People sampled": "4", "Median minutes per case": "6.1" });
      for (const [field, value] of Object.entries({ Method: "Timed cases", Source: "Work register", "Measured by": "PM with team" }))
        await totals.getByLabel(field).selectOption(value);
      await click(totals, "Save team totals");
      await visible(manager, /60 cases across 4 people/);
      await click(manager, "Sign baseline");
      await visible(manager, /^PM signed version/);
    });
    await test.step("13 Owner agrees the baseline", async () => {
      await visit(owner, "current-process");
      await click(owner, "Agree baseline");
      await visible(owner, /Stage 3 of 7/);
    });
    const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true }).click();
    const check = (page: Page, label: string) => page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    async function passes(page: Page, ...labels: string[]) {
      await tab(page, "Checks");
      for (const label of labels) await visible(check(page, label), "Pass");
    }
    const register = async (name: string) => {
      const chip = manager.getByRole("navigation", { name: "Scoping registers" })
        .getByRole("button", { name: new RegExp("^" + name) });
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true");
    };
    const requirement = "Show box counts";
    const corrected = "Show daily box counts";
    await test.step("14 Manager defines scope, links acceptance and closes the question and risk", async () => {
      await visit(manager, "scoping");
      const form = manager.getByRole("region", { name: "Scoping editor" });
      for (const [list, title, status] of [
        ["Scope", "Dispatch", "In"], ["Requirements", requirement, "Must"], ["Acceptance", "Total matches ledger", "Linked"],
        ["Questions", "When to count", "Blocking"], ["Risks", "Late boxes", "Blocking"],
      ] as const) {
        await register(list);
        await click(manager, "+ Add");
        await form.getByLabel("Title").fill(title);
        if (list === "Scope") await form.getByLabel("Status").selectOption("in");
        else await fill(form, { Owner: "Shipping", Due: due });
        if (list === "Requirements") {
          await form.getByLabel("Priority").selectOption("must");
          await form.getByRole("combobox", { name: "Scope", exact: true }).selectOption("S1");
          await form.getByLabel("Rollout step").fill("1");
        }
        if (list === "Acceptance") await form.getByLabel("Covers").selectOption("F1");
        await click(form, "Save");
        const row = manager.getByRole("button", { name: new RegExp(title) });
        await visible(row, status);
        await expect(manager.getByText(/not in one tracker project/)).toHaveCount(0);
        if (list === "Questions" || list === "Risks") {
          await row.click();
          const risk = list === "Risks";
          const action = risk ? "Resolve risk" : "Answer and close";
          await click(manager, action);
          await manager.getByLabel(risk ? "How was this risk resolved?" : "Answer", { exact: true })
            .fill(risk ? "Reconcile after delivery" : "At closing time");
          await click(manager, action);
          await visible(row, "Closed");
        }
      }
      await expectNoSideScroll(manager, width);
    });
    await test.step("15 Manager defines a team measure", async () => {
      await visit(manager, "scoping");
      await tab(manager, "Team measures");
      await click(manager, "Add definition");
      await fill(manager, { Register: "Ledger", "Count rule": "Once per box", "Team sample": "All shifts",
        "Savings formula": "Minutes saved per box", "Measure key 1": "duration", "Unit 1": "minutes" });
      await click(manager, "Save definition");
      await visible(manager, "duration · minutes");
    });
    await test.step("16 Owner sets both sets of limits", async () => {
      await visit(owner, "scoping");
      await tab(owner, "Team measures");
      await click(owner, "Edit limits");
      for (const day of ["Day 30", "Day 90"]) {
        await owner.getByLabel(day + " failure comparison").selectOption(">=");
        await fill(owner, { [day + " success"]: "5", [day + " failure"]: "6" });
      }
      await click(owner, "Save limits");
      for (const day of ["Day 30", "Day 90"]) {
        await visible(owner, day + " success · < 5");
        await visible(owner, day + " failure · >= 6");
      }
    });
    await test.step("17 Manager signs measures and records cost, plans and overlap", async () => {
      await visit(manager, "scoping");
      await tab(manager, "Team measures");
      await click(manager, "Sign as PM");
      await visible(manager, /^PM · Manager/);
      async function add(name: string, values: Record<string, string>) {
        const section = manager.getByRole("region", { name });
        await click(section, "Add");
        await fill(section, values);
        await click(section, "Save");
        await visible(section, "Revision 1");
      }
      await tab(manager, "Cost estimate");
      await add("Cost estimate", { "Estimated cost including currency and period": "ZAR 500 per month" });
      await tab(manager, "Plans");
      await add("Fallback plan", { "Fallback action": "Switch to paper", Level: "Warehouse",
        "After step three": "Reconcile counts", "Fallback owner email": tokens.Owner + "@example.test" });
      await add("Incident response", { "Responsible party": "Stock control", "Information officer": "Duty officer",
        "Deputy information officer": "Duty deputy", Operator: "Warehouse lead", Containment: "Disconnect scanners",
        "Preserve evidence": "Retain logs", "Route to information officer": "Call duty officer", "Notice decision": "Review impact" });
      await tab(manager, "PM overlap");
      await manager.getByRole("checkbox", { name: /manually reviewed/ }).check();
      await manager.getByLabel("Next review due").fill(due);
      await click(manager, "Record review");
      await visible(manager.getByRole("region", { name: "PM overlap" }), new RegExp("Due " + due));
      await passes(manager, "Cost estimate", "Fallback and incident plans", "PM overlap");
    });
    await test.step("18 Owner signs the measures", async () => {
      await visit(owner, "scoping");
      await tab(owner, "Team measures");
      await click(owner, "Sign as business owner");
      await visible(owner, /Business owner · Owner/);
      await passes(owner, "Measure definition");
    });
    await test.step("19 Manager records reasons for the remaining POPIA items", async () => {
      await visit(manager, "popia");
      const items = manager.getByRole("article").filter({ has: button(manager, "Save record") });
      await expect(items).toHaveCount(12);
      for (let i = 0; i < 12; i++) await exclude(items.nth(i));
      await expect(manager.getByText("Waiting for IO", { exact: true })).toHaveCount(12);
    });
    await test.step("20 Officer exempts the remaining items", async () => {
      await visit(officer, "popia");
      for (let count = 3; count <= 14; count++) {
        await button(officer, "Exempt").first().click();
        await visible(officer, count + " of 14 decided for the freeze");
      }
    });
    const card = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
    const entries = [["Claim", "C-1"], ["Purpose", "P-1"]] as const;
    async function saveLinks(name: string, revision: number) {
      await manager.getByRole("combobox", { name: "Requirement" }).selectOption("F1");
      await manager.getByRole("combobox", { name: "Acceptance test" }).selectOption("AC1");
      await click(manager, "Save");
      const item = card(manager, name);
      await visible(item, "Waiting for IO");
      await visible(item, "Requirement F1 · v" + revision + " / Test AC1 · v1");
    }
    await test.step("21 Manager declares SR-4 unused and links the claim and purpose", async () => {
      await visit(manager, "scoping");
      await tab(manager, "Staff rules");
      await manager.getByRole("radio", { name: "Not used" }).check();
      await click(manager, "Save SR-4");
      await expect(card(manager, "SR-4")).toContainText("Waiting for IO");
      await tab(manager, "Document pack");
      for (const [kind, name] of entries) {
        await click(manager, "Add " + kind.toLowerCase());
        await fill(manager, { [kind]: kind + " for shipping", "Lawful ground": "Consent", Fields: "Quantity",
          Recipients: "Shipping", Reviewer: "Team lead" });
        await manager.getByRole("combobox", { name: "Staff rule" }).selectOption("SR-1");
        await saveLinks(name, 1);
      }
    });
    await test.step("21a Manager completes rollout conditions for steps 0–3", async () => {
      await tab(manager, "Rollout conditions");
      const section = manager.getByRole("region", { name: "Rollout conditions" });
      await click(section, "Add");
      for (const step of [0, 1, 2, 3]) await section.getByText(new RegExp("^Step " + step + " ·")).click();
      const fields = section.getByRole("textbox");
      await expect(fields.first()).toBeVisible();
      for (const field of await fields.all()) await field.fill("Pilot plan");
      await click(section, "Save");
      await visible(section, "Revision 1");
      await passes(manager, "Step conditions");
    });
    async function checkPack() {
      await tab(officer, "Document pack");
      for (const [, name] of entries) {
        const item = card(officer, name);
        await click(item, "Mark as checked");
        await visible(item, "Checked");
      }
      await passes(officer, "Pack v2", "Staff rules");
    }
    await test.step("22 Officer approves SR-4 and checks both pack entries", async () => {
      await visit(officer, "scoping");
      await tab(officer, "Staff rules");
      await click(officer, "Approve SR-4");
      await visible(card(officer, "SR-4"), "Approved");
      await checkPack();
    });
    await test.step("23 Manager assigns evidence and links the answered question", async () => {
      await visit(manager, "scoping");
      await tab(manager, "Evidence owners");
      for (const [, name] of entries) {
        const item = card(manager, name);
        await click(item, "Assign owner");
        await item.getByRole("combobox", { name: "Owner" }).selectOption(String(tokens.ownerId));
        await item.getByRole("checkbox", { name: /When to count/ }).check();
        await click(item, "Save owner and links");
        await visible(item, name + " · Owner");
        await visible(item, "Needs confirmation");
      }
    });
    async function confirmEvidence(first: boolean) {
      await visit(owner, "scoping");
      await tab(owner, "Evidence owners");
      for (const [, name] of entries) {
        const item = card(owner, name);
        await visible(item, name + " · Owner");
        await visible(item, /When to count/);
        if (first || await button(item, "Confirm").isVisible()) await click(item, "Confirm");
        await visible(item, /^Confirmed /);
      }
      await tab(owner, "Checks");
      await expect(button(owner, "Readiness 13/13")).toBeVisible();
      await expect(owner.getByText("Pass", { exact: true })).toHaveCount(13);
      await expect(button(owner, "Freeze the package")).toBeDisabled();
    }
    await test.step("24 Owner confirms both items but cannot freeze", () => confirmEvidence(true));
    async function freeze(n: number) {
      await visit(manager, "scoping");
      await click(manager, "Freeze the package");
      await click(manager, "Freeze and send to gate");
      await expect(manager).toHaveURL(new RegExp("/" + key + "/R1/gate$"));
      await visible(manager, new RegExp("^Snapshot S-" + n + ", frozen by"));
      await expect(manager.getByText("Pass", { exact: true })).toHaveCount(13);
      await expect(manager.getByText("Not signed", { exact: true })).toHaveCount(2);
    }
    async function sign(page: Page, action: string, n: number) {
      await visit(page, "gate");
      await click(page, action);
      await visible(page, "Sign snapshot S-" + n + "? You cannot undo a signature.");
      await click(page, "Sign");
    }
    async function signPackage(n: number) {
      await sign(owner, "Sign package", n);
      await visible(owner, /^Signed by Owner on /);
      await visible(owner, "Not signed");
      await visible(owner, /Stage 4 of 7/);
    }
    await test.step("25 Manager freezes the first package", async () => {
      await freeze(1);
      await expectNoSideScroll(manager, width);
    });
    await test.step("26 Owner signs only the package for S-1", () => signPackage(1));
    await test.step("27 Officer refuses S-1 and returns to Scoping", async () => {
      await visit(officer, "gate");
      await officer.getByLabel("Reason for refusal").fill("Specify the counting interval");
      await click(officer, "Refuse and return to Scoping");
      await visible(officer, "Returned to Scoping.");
      await officer.getByRole("link", { name: "Open Scoping" }).click();
      await visible(officer, /Returned from the Scoped gate on .*: Specify the counting interval/);
    });
    await test.step("28 Manager corrects the requirement and sees freeze blocked", async () => {
      await visit(manager, "scoping");
      await register("Requirements");
      await manager.getByRole("button", { name: new RegExp(requirement) }).click();
      const dialog = manager.getByRole("dialog");
      await click(dialog, "Edit");
      await dialog.getByLabel("Title", { exact: true }).fill(corrected);
      await click(dialog, "Save");
      await expect(dialog).toHaveCount(0);
      await visible(manager, corrected);
      await register("Readiness");
      await visible(check(manager, "Pack v2"), "Pending");
      const control = button(manager, "Freeze the package");
      await expect(control).toBeDisabled();
      await expect(control).toHaveAccessibleDescription(/\d+ of 13 checks pass\./);
    });
    await test.step("29 Manager saves new pack versions with current links", async () => {
      await tab(manager, "Document pack");
      for (const [, name] of entries) {
        await click(card(manager, name), "Change");
        await saveLinks(name, 2);
        await visible(card(manager, name), name + " · Version 2");
      }
    });
    await test.step("30 Officer checks the revised entries", async () => {
      await visit(officer, "scoping");
      await checkPack();
    });
    await test.step("30a Owner verifies or renews each confirmation", () => confirmEvidence(false));
    await test.step("31 Manager freezes S-2 with no signatures and cannot decide", async () => {
      await freeze(2);
      await expect(manager.getByRole("button", { name: /^(Sign pack|Refuse )/ })).toHaveCount(0);
      await manager.getByText(/^Show \d+ items$/).click();
      await visible(manager, new RegExp(corrected));
    });
    await test.step("32 Owner signs the package for S-2", () => signPackage(2));
    await test.step("33 Officer signs pack v2 and verifies approval and activity", async () => {
      await sign(officer, "Sign pack v2", 2);
      async function approved() {
        await expect(officer.getByRole("heading", { name: "Scope approved" })).toBeVisible();
        await visible(officer, /Stage 5 of 7/);
        await visible(officer, /^Snapshot S-2 has both signatures/);
        await visible(officer, /^Signed by Owner on /);
        await visible(officer, /^Signed by Officer on /);
      }
      await approved();
      await officer.reload();
      await approved();
      await visit(officer, "activity");
      const rows = officer.getByRole("listitem");
      const earlier = button(officer, "Earlier activity");
      const sentBack = officer.getByText("Request sent back", { exact: true });
      const refused = officer.getByText("Plan refused", { exact: true });
      const freezes = officer.getByText("Package frozen", { exact: true });
      while (await earlier.isVisible()) {
        if (await sentBack.isVisible() && await refused.isVisible() && await freezes.count() === 2) break;
        const count = await rows.count();
        await earlier.click();
        await expect.poll(async () => !await earlier.isVisible() || await rows.count() > count).toBe(true);
      }
      await expect(sentBack).toBeVisible();
      await expect(refused).toBeVisible();
      await expect(freezes).toHaveCount(2);
      await expectNoSideScroll(officer, width);
    });
  } finally {
    try {
      await Promise.all(contexts.map(context => context.close()));
    } finally {
      await copyStore(before, DB_PATH);
    }
  }
});
