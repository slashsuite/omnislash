import { expect, test } from "bun:test";
import { freezeChecks, intakeChecks } from "../../../../platform/state-machine/src/release-checks.ts";
import { jasperFacts, NOT_RECORDED } from "../../../cli/src/release-facts.ts";
import { checkActions } from "./check-actions.ts";

const facts = jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
const check = (id: string, gaps: string[] = []) => ({ id, gaps, pass: false, label: id });
const scope = (id: string, ...gaps: string[]) => checkActions("scoping", [check(id, gaps)]).rows[0]!.action!;
test("each intake check contributes once, including a missing request or a hold", () => {
  const checks = ["sensitive", "overlap", "budget", "discovery"].map(id => check(id));
  expect(intakeChecks(facts).map(c => c.id)).toEqual(checks.map(c => c.id));
  const result = checkActions("intake", checks);
  expect(result.open).toEqual(["Requester", "PM", "Sponsor", "PM"]);
  expect(result.summary).toBe("4 checks open: PM 2, Sponsor 1, Requester 1");
  expect(checkActions("intake", checks, { hold: true }).rows[0]!.action).toEqual({
    role: "IO", text: "Ask an administrator about the held text. No page can release this hold yet.",
  });
  expect(result.rows[0]!.action).toEqual({ role: "Requester", text: "Complete the missing request." });
  expect(checkActions("intake", checks, { noSponsor: true }).summary).toBe("4 checks open: PM 3, Requester 1");
  expect(result.rows[1]!.action!.text).not.toBe(scope("overlap").text);
});

test("freeze checks count only open rows in role order", () => {
  const checks = [...Array.from({ length: 10 }, (_, n) => "check-" + (n + 1)), "overlap", "recheck", "cost"]
    .map(id => check(id, [NOT_RECORDED]));
  expect(freezeChecks(facts).map(c => c.id)).toEqual(checks.map(c => c.id));
  const result = checkActions("scoping", checks);
  expect(result.open).toEqual([...Array(11).fill("PM"), "Evidence owner", "Architect"]);
  expect(result.summary).toBe("13 checks open: PM 11, Architect 1, Evidence owner 1");
  expect(checkActions("scoping", checks.map(c => ({ ...c, pass: true }))).summary).toBe("0 checks open");
  expect(checkActions("scoping", [check("cost")]).summary).toBe("1 check open: Architect 1");
});

test("measure preparation precedes limits, then PM and owner sign in order", () => {
  const limit = "Time day30 success needs a numeric limit", pm = "Missing PM signature", owner = "Missing business owner signature";
  const measure = (...gaps: string[]) => scope("check-5", ...gaps);
  for (const gap of ["Missing measure definition", "Missing quality limits", "Time has no unit"]) {
    expect(measure(owner, pm, limit, gap)).toEqual(measure(gap));
    expect(measure(gap).role).toBe("PM");
  }
  expect(measure(owner, pm, limit)).toEqual(measure(limit));
  expect(measure(limit).role).toBe("Business owner");
  expect(measure(owner, pm)).toEqual(measure(pm));
  expect(measure(pm).role).toBe("PM");
  expect(measure(owner).role).toBe("Business owner");
  expect(measure(owner).text).toContain("Sign");
});

test("only prepared POPIA items can go to the IO", () => {
  const clearance = "Item needs IO clearance or a signed exemption";
  for (const [area, id] of [["intake", "discovery"], ["scoping", "check-6"]] as const) {
    const rows = [check(id, [clearance])];
    expect(checkActions(area, rows).open).toEqual(["IO"]);
    expect(checkActions(area, rows, { preparationMissing: true }).open).toEqual(["PM"]);
    expect(checkActions(area, [check(id, [clearance, "Missing item"])]).open).toEqual(["PM"]);
  }
});

test("complete evidence and plans before requesting review or appointment", () => {
  for (const gap of ["Claim needs IO review", "Claim needs a reviewer"]) {
    expect(scope("check-7", gap).role).toBe("IO");
    expect(scope("check-7", gap, "Claim has incomplete links").role).toBe("PM");
  }
  expect(scope("check-8", "Staff needs IO approval").role).toBe("IO");
  expect(scope("check-8", "Staff needs IO approval", NOT_RECORDED).role).toBe("PM");
  expect(scope("check-9", "Missing fallback owner")).toEqual({
    role: "Business owner", text: "Choose a fallback owner and ask an administrator to record the appointment.",
  });
  expect(scope("check-9", "Missing fallback owner", "Missing incident plan").role).toBe("PM");
});

test("the PM adds missing records before deciding scope or documenting coverage", () => {
  expect(scope("check-2", "No scope items", NOT_RECORDED)).toEqual({ role: "PM", text: "Add a scope item, then choose In or Out." });
  for (const id of ["check-3", "check-4"])
    expect(scope(id, "No requirements", NOT_RECORDED)).toEqual({ role: "PM", text: "Add the first requirement." });
});
