import { expect, it } from "vitest";
import {
  decideFlow,
  FLOW_ACTORS,
  RELEASE_FLOW_EDGES,
  releaseFlowMachine,
  stageNumber,
  type FlowMove,
  type FlowState,
  type Role,
} from "../src/release-flow";
import {
  coverageState,
  dependencyCycle,
  evidenceNeedsConfirmation,
  freezeChecks,
  intakeChecks,
  measureDefinitionGaps,
  staffingChecks,
  type ReleaseFacts,
} from "../src/release-checks";
import { dec3, dec19, jan9, jan12, jan13, jan14, feb3, feb5, measure } from "./prj14-story";

function move(type: FlowMove["type"], role: Role | "system", on: string, extra: Partial<FlowMove> = {}): FlowMove {
  return { type, actor: role === "system" ? { kind: "system" } : { kind: "person", roles: [role] }, on, ...extra };
}
const guard = { ok: false, why: "guard" };
const machine = { ok: false, why: "machine" };
const to = (state: FlowState) => ({ ok: true, to: state });
const states = Object.keys(RELEASE_FLOW_EDGES) as FlowState[];
it("pins each stage and permits exactly the listed moves, including self moves", () => {
  expect(states.map((s) => [s, stageNumber(s)])).toEqual([
    ["intake", 1],
    ["current_process", 2],
    ["scoping", 3],
    ["scoped_gate", 4],
    ["steering", 5],
    ["steering_wait", 5],
    ["steering_review", 5],
    ["steering_sponsor", 5],
    ["steering_dispute", 5],
    ["steering_started", 5],
    ["steering_staffed", 5],
    ["build", 6],
    ["closed", null],
  ]);
  expect(Object.keys(releaseFlowMachine.states)).toEqual(states);
  const edges: Record<FlowMove["type"], [Role | "system", Partial<Record<FlowState, FlowState>>]> = {
    cancel: ["sponsor", Object.fromEntries(states.slice(0, -2).map((s) => [s, "closed"]))],
    start_discovery: ["sponsor", { intake: "current_process" }],
    accept_provider: ["steering_chair", { intake: "scoping" }],
    send_back: ["sponsor", { intake: "intake" }],
    reject: ["sponsor", { intake: "closed" }],
    agree_baseline: ["business_owner", { current_process: "scoping" }],
    freeze: ["pm", { scoping: "scoped_gate" }],
    plan_signed: ["io", { scoped_gate: "steering" }],
    refuse_plan: ["business_owner", { scoped_gate: "scoping" }],
    start: ["steering_recorder", { steering: "steering_started", steering_review: "steering_started" }],
    wait: ["steering_recorder", { steering: "steering_wait", steering_review: "steering_sponsor" }],
    ceo: ["steering_recorder", { steering: "steering_dispute", steering_review: "steering_dispute" }],
    review_due: ["system", { steering_wait: "steering_review" }],
    keep_waiting: ["sponsor", { steering_sponsor: "steering_wait" }],
    steering_close: ["sponsor", { steering_sponsor: "closed" }],
    ceo_start: ["steering_chair", { steering_dispute: "steering_started" }],
    ceo_wait: ["steering_chair", { steering_dispute: "steering_wait" }],
    dispute_missed: ["system", { steering_dispute: "steering_dispute" }],
    confirm_staffing: ["architect", { steering_started: "steering_staffed" }],
    slip: ["architect", { steering_started: "steering", steering_staffed: "steering" }],
    tickets_created: ["architect", { steering_staffed: "build" }],
  };
  for (const type of Object.keys(FLOW_ACTORS) as FlowMove["type"][]) {
    const [role, targets] = edges[type];
    const m = move(type, role, type === "review_due" || type === "dispute_missed" ? "2027-02-18" : "2027-02-09", {
      reason: "Revised plan",
      nextReviewOn: "2027-03-01",
      nextDeadline: "2027-03-01",
    });
    const f = { ...feb5, provider: type === "accept_provider" };
    for (const state of states) {
      const target = targets[state];
      expect(decideFlow(state, m, f), state + " " + type).toMatchObject(target ? to(target) : machine);
      if (target)
        expect(decideFlow(state, { ...m, actor: { kind: "system" } }, f)).toMatchObject(
          role === "system" || type === "slip" ? to(target) : guard,
        );
    }
  }
});
it("lets a direct PM start only unsponsored discovery with all evidence", () => {
  const pm = move("start_discovery", "pm", "2026-12-03");
  const facts = { ...dec3, sponsorAssignedByCeo: false };
  expect(decideFlow("intake", pm, facts)).toEqual(to("current_process"));
  expect(decideFlow("intake", move("start_discovery", "sponsor", pm.on), facts)).toMatchObject(guard);
  expect(decideFlow("intake", pm, dec3)).toMatchObject(guard);
  expect(decideFlow("intake", { ...pm, actor: { kind: "person", roles: ["pm"], deputy: "project" } }, facts)).toMatchObject(guard);
  for (const type of ["reject", "send_back", "cancel"] as const)
    expect(decideFlow("intake", { ...pm, type, reason: "Duplicate" }, facts)).toMatchObject(guard);
  expect(decideFlow("intake", pm, { ...facts, discoveryBudgetRecorded: false, sensitiveDataPassed: false })).toMatchObject({
    ...guard, checks: [{ id: "sensitive" }, { id: "budget" }],
  });
});

it("checks budget, clearance and sponsor authority", () => {
  const m = move("start_discovery", "sponsor", "2026-12-03");
  expect(decideFlow("intake", m, dec3)).toEqual(to("current_process"));
  expect(decideFlow("intake", m, { ...dec3, discoveryBudgetRecorded: false })).toMatchObject({
    ...guard,
    message: expect.stringContaining("budget"),
  });
  expect(decideFlow("intake", move(m.type, "business_owner", m.on), dec3)).toMatchObject(guard);
  expect(decideFlow("unknown", m, dec3)).toMatchObject(machine);
});
it("requires a discovery mark and IO clearance or exemption for every marked item", () => {
  const m = move("start_discovery", "sponsor", "2026-12-03");
  const unmarked = { key: "POP-1", discovery: false };
  const pending = { key: "POP-2", discovery: true };
  const cleared = { key: "POP-3", discovery: true, ioDecision: "cleared" } as const;
  const exempt = { key: "POP-4", discovery: true, ioDecision: "not_applicable" } as const;
  const mark = "PM must mark the POPIA items that discovery needs";
  const clearance = "POP-2 needs IO clearance or a signed exemption";
  function check(popia: ReleaseFacts["popia"], gap?: string) {
    const facts = { ...dec3, popia };
    const failures = gap ? [{ id: "discovery", pass: false, gaps: [gap] }] : [];
    expect(intakeChecks(facts).filter((c) => !c.pass)).toMatchObject(failures);
    expect(decideFlow("intake", m, facts)).toMatchObject(gap ? { ...guard, checks: failures } : to("current_process"));
  }
  check([], mark);
  check([unmarked], mark);
  check([pending], clearance);
  check([cleared]);
  check([exempt]);
  check([cleared, pending], clearance);
  check([unmarked, cleared, exempt]);
});
it("requires approval by the first sample day", () => {
  for (const day of ["06", "07", "08"]) {
    expect(
      decideFlow("current_process", move("agree_baseline", "business_owner", "2026-12-19"), {
        ...dec19,
        baseline: { ...dec19.baseline, firstCollectionOn: "2026-12-" + day },
      }),
    ).toMatchObject(day === "06" ? guard : to("scoping"));
  }
});
const freeze = move("freeze", "pm", "2027-01-12");
it("takes coverage from draft to complete with the pilot step for F6", () => {
  expect(coverageState(jan9)).toBe("draft");
  expect(decideFlow("scoping", { ...freeze, on: "2027-01-09" }, jan9)).toMatchObject({
    ...guard,
    checks: expect.arrayContaining([expect.objectContaining({ id: "check-4", gaps: ["F6 has no rollout step"] })]),
  });
  expect(coverageState(jan12)).toBe("complete");
  expect(freezeChecks(jan12).filter((c) => c.pass)).toHaveLength(13);
  expect(decideFlow("scoping", freeze, jan12)).toEqual(to("scoped_gate"));
  expect(measureDefinitionGaps(measure)).toEqual([]);
});
const failures: [string, (f: ReleaseFacts) => void, string][] = [
  [
    "check-1",
    (f) => {
      f.sources[0]!.known = false;
    },
    "register",
  ],
  [
    "check-1",
    (f) => {
      delete f.questions[0]!.testKey;
    },
    "Q5",
  ],
  [
    "check-1",
    (f) => {
      f.risks.push({ key: "R1", blocking: true, open: true });
    },
    "R1",
  ],
  [
    "check-2",
    (f) => {
      f.scope[0]!.scopeState = null;
    },
    "S1",
  ],
  [
    "check-3",
    (f) => {
      f.criteria = f.criteria.filter((c) => !c.covers.includes("F5"));
    },
    "F5",
  ],
  [
    "check-4",
    (f) => {
      delete f.requirements[5]!.owner;
    },
    "F6",
  ],
  [
    "check-5",
    (f) => {
      delete f.measure!.measures[1]!.day90!.failure;
    },
    "bounces",
  ],
  [
    "check-5",
    (f) => {
      f.measure!.ownerSigned = false;
    },
    "business owner",
  ],
  [
    "check-5",
    (f) => {
      f.measure!.measures[0]!.day30!.success!.value = NaN;
    },
    "time",
  ],
  [
    "check-6",
    (f) => {
      delete f.popia[5]!.ioDecision;
    },
    "POP-6",
  ],
  [
    "check-7",
    (f) => {
      f.claims[4]!.evidence = { document: "doc5" };
    },
    "C-5",
  ],
  [
    "check-7",
    (f) => {
      delete f.purposes[0]!.reviewer;
    },
    "P-1",
  ],
  [
    "check-7",
    (f) => {
      f.purposes[1]!.evidence = { requirement: "F2", test: "AC1" };
    },
    "P-2",
  ],
  [
    "check-8",
    (f) => {
      delete f.sr4.approvedOn;
    },
    "SR-4",
  ],
  [
    "check-9",
    (f) => {
      delete f.fallbackOwner;
    },
    "fallback",
  ],
  [
    "check-10",
    (f) => {
      delete f.conditions[0]!.validity;
    },
    "check5",
  ],
  [
    "check-10",
    (f) => {
      f.conditions.shift();
    },
    "check5",
  ],
  [
    "overlap",
    (f) => {
      f.overlapOn = "2027-01-07";
    },
    "overlap",
  ],
  [
    "recheck",
    (f) => {
      f.evidence.push({ key: "E1", changedSinceValidation: true, dependents: ["F2"] });
    },
    "F2",
  ],
  [
    "cost",
    (f) => {
      f.costRecorded = false;
    },
    "cost",
  ],
];
it.each(failures)("reports %s with the affected item (%#)", (id, change, key) => {
  const f = structuredClone(jan12);
  change(f);
  expect(decideFlow("scoping", freeze, f)).toMatchObject({
    ...guard,
    message: expect.stringContaining(key),
    checks: expect.arrayContaining([expect.objectContaining({ id, pass: false })]),
  });
});
it("PRJ-21 skips current process and the measure only as a provider", () => {
  const m = move("accept_provider", "steering_chair", "2026-12-03");
  expect(decideFlow("intake", m, dec3)).toMatchObject(guard);
  expect(decideFlow("intake", m, { ...dec3, provider: true })).toEqual(to("scoping"));
  const f = { ...jan12, provider: true };
  delete f.measure;
  expect(decideFlow("scoping", freeze, f)).toEqual(to("scoped_gate"));
});
it("requires both signatures on S-9 in either order, even with all POPIA items exempt", () => {
  for (const role of ["io", "business_owner"] as const) {
    const m = move("plan_signed", role, "2027-01-14");
    const f: ReleaseFacts = { ...jan14, popia: jan14.popia.map((i) => ({ ...i, ioDecision: "not_applicable" })) };
    expect(decideFlow("scoped_gate", m, f)).toEqual(to("steering"));
    if (role === "io") delete f.packSignedFor;
    else delete f.packageSignedFor;
    expect(decideFlow("scoped_gate", m, f)).toMatchObject(guard);
  }
  expect(
    decideFlow("scoped_gate", move("plan_signed", "io", "2027-01-14"), { ...jan13, packSignedFor: "S-8" }),
  ).toMatchObject(guard);
});
it.each(["refuse_plan", "plan_signed"] as const)("limits IO authority for %s", (type) => {
  const m = move(type, "io", "2027-01-14", { reason: "Review" });
  const target = to(type === "refuse_plan" ? "scoping" : "steering");
  expect(decideFlow("scoped_gate", m, jan14)).toEqual(target);
  expect(
    decideFlow("scoped_gate", { ...m, actor: { kind: "person", roles: ["io"], deputy: "project" } }, jan14),
  ).toMatchObject(guard);
  expect(decideFlow("scoped_gate", { ...m, actor: { kind: "person", roles: ["deputy_io"] } }, jan14)).toEqual(target);
});
it("starts PRJ-14 and creates tickets only after staffing", () => {
  expect(decideFlow("steering", move("start", "steering_recorder", "2027-02-03"), feb3)).toEqual(
    to("steering_started"),
  );
  const m = move("confirm_staffing", "architect", "2027-02-05");
  expect(decideFlow("steering_started", m, feb5)).toEqual(to("steering_staffed"));
  expect(decideFlow("steering_staffed", { ...m, type: "tickets_created" }, feb5)).toEqual(to("build"));
  const f = structuredClone(feb5);
  f.dependencies[1]!.dependsOn.push("app");
  expect(dependencyCycle(f.dependencies)).toEqual(["app", "service"]);
  expect(decideFlow("steering_started", m, f)).toMatchObject({
    ...guard,
    message: expect.stringMatching(/app.*service/),
  });
  expect(
    staffingChecks({ ...feb3, usesProvider: true, dependencies: [{ key: "app", dependsOn: [] }] })
      .filter((c) => !c.pass)
      .map((c) => c.id),
  ).toEqual(["people", "provider", "dates"]);
});
it("keeps PRJ-17 and PRJ-9 disputed until the CEO decides, including on deadline day", () => {
  expect(
    decideFlow("steering", move("ceo", "steering_recorder", "2027-02-03", { nextDeadline: feb3.deadline }), feb3),
  ).toEqual(to("steering_dispute"));
  const dispute = (m: FlowMove) => decideFlow("steering_dispute", m, feb3);
  for (const type of ["ceo_start", "ceo_wait"] as const) {
    const m = move(type, "steering_chair", "2027-02-09", { nextReviewOn: feb3.nextReviewOn });
    const target = to(type === "ceo_wait" ? "steering_wait" : "steering_started");
    expect(dispute(m)).toEqual(target);
    expect(dispute({ ...m, on: feb3.deadline })).toEqual(target);
    expect(dispute({ ...m, actor: { kind: "person", roles: ["steering_chair"], deputy: "project" } })).toMatchObject(
      guard,
    );
    expect(dispute({ ...m, on: "2027-02-11" })).toMatchObject(guard);
  }
  const missed = move("dispute_missed", "system", "2027-02-11");
  expect(dispute(missed)).toMatchObject(guard);
  expect(dispute({ ...missed, nextDeadline: missed.on })).toMatchObject(guard);
  const next = { ...missed, nextDeadline: "2027-02-17" };
  expect(dispute({ ...next, on: feb3.deadline })).toMatchObject(guard);
  expect(dispute(next)).toEqual(to("steering_dispute"));
});
it("sends PRJ-11 to its sponsor on a second Wait", () => {
  const wait = move("wait", "steering_recorder", "2027-02-03");
  for (const nextReviewOn of [wait.on, "2027-02-30", "tomorrow"])
    expect(decideFlow("steering", { ...wait, nextReviewOn }, feb3)).toMatchObject(guard);
  expect(decideFlow("steering", { ...wait, nextReviewOn: feb3.nextReviewOn }, feb3)).toEqual(to("steering_wait"));
  const due = move("review_due", "system", feb3.nextReviewOn);
  expect(decideFlow("steering_wait", { ...due, on: "2027-02-16" }, feb3)).toMatchObject(guard);
  expect(decideFlow("steering_wait", due, feb3)).toEqual(to("steering_review"));
  expect(decideFlow("steering_review", { ...wait, on: due.on }, feb3)).toEqual(to("steering_sponsor"));
  expect(
    decideFlow("steering_sponsor", move("keep_waiting", "sponsor", due.on, { nextReviewOn: "2027-03-01" }), feb3),
  ).toMatchObject(guard);
  expect(
    decideFlow("steering_sponsor", move("steering_close", "sponsor", due.on, { reason: "No capacity" }), feb3),
  ).toEqual(to("closed"));
});
it("requires a sponsor reason to cancel before build", () => {
  const cancel = move("cancel", "sponsor", freeze.on, { reason: "No funding" });
  expect(decideFlow("scoping", cancel, jan12)).toEqual(to("closed"));
  expect(decideFlow("scoping", { ...cancel, reason: "  " }, jan12)).toMatchObject(guard);
  expect(decideFlow("build", cancel, jan12)).toMatchObject(machine);
});
const links = [
  { store: "requirement", key: "F2", revision: 3 },
  { store: "criterion", key: "AC1", revision: 1 },
];
const current = {
  releaseId: "S-9",
  evidenceKey: "E1",
  ownerPersonId: 7,
  ownerActive: true,
  assignmentRevision: 2,
  inputs: links,
};
const confirmed = {
  releaseId: "S-9",
  evidenceKey: "E1",
  ownerPersonId: 7,
  assignmentRevision: 2,
  inputs: links,
  confirmedByPersonId: 7,
  seq: 41,
};
const stale = (now: Record<string, unknown>, was: unknown = confirmed) =>
  evidenceNeedsConfirmation({ ...current, ...now }, was);
it("keeps a confirmation by the active owner on the same assignment and input revisions", () => {
  expect(evidenceNeedsConfirmation(current, confirmed)).toBe(false);
  expect(stale({ inputs: [...links].reverse() })).toBe(false);
  expect(stale({ inputs: [{ store: "a b", key: "Mixed Case", revision: 1 }] }, {
    ...confirmed,
    inputs: [{ store: "a b", key: "Mixed Case", revision: 1 }],
  })).toBe(false);
});
it.each<[string, Record<string, unknown>]>([
  ["an added link", { inputs: [...links, { store: "document", key: "doc5", revision: 1 }] }],
  ["a removed link", { inputs: links.slice(1) }],
  ["a changed revision", { inputs: [{ ...links[0]!, revision: 4 }, links[1]] }],
  ["the same key in another store", { inputs: [{ ...links[0]!, store: "criterion" }, links[1]] }],
  ["a different key case", { inputs: [{ ...links[0]!, key: "f2" }, links[1]] }],
  ["a reassigned owner", { ownerPersonId: 8 }],
  ["a reassignment back to the same owner", { assignmentRevision: 3 }],
  ["an inactive owner", { ownerActive: false }],
  ["another release", { releaseId: "S-10" }],
  ["other evidence", { evidenceKey: "E2" }],
])("asks again after %s", (_, change) => {
  expect(stale(change)).toBe(true);
});
it("compares store and key as a pair so no delimiter collides", () => {
  const pair = (store: string, key: string) => [{ store, key, revision: 1 }];
  expect(stale({ inputs: pair("a:b", "c") }, { ...confirmed, inputs: pair("a", "b:c") })).toBe(true);
  expect(stale({ inputs: pair("a", "b\u0000c") }, { ...confirmed, inputs: pair("a\u0000b", "c") })).toBe(true);
  expect(stale({ inputs: pair("a:b", "c") }, { ...confirmed, inputs: pair("a:b", "c") })).toBe(false);
});
it("asks again when the signer is not the current owner", () => {
  expect(stale({}, { ...confirmed, confirmedByPersonId: 8 })).toBe(true);
  expect(stale({ ownerPersonId: 8 }, { ...confirmed, ownerPersonId: 8 })).toBe(true);
});
it("treats an absent confirmation or malformed facts as needing confirmation", () => {
  for (const was of [undefined, null, {}, [], "confirmed", 41, true])
    expect(evidenceNeedsConfirmation(current, was)).toBe(true);
  for (const now of [undefined, null, {}, [], "current"]) expect(evidenceNeedsConfirmation(now, confirmed)).toBe(true);
  const { seq: _seq, ...noSeq } = confirmed;
  const { ownerActive: _active, ...noActive } = current;
  expect(stale({}, noSeq)).toBe(true);
  expect(evidenceNeedsConfirmation(noActive, confirmed)).toBe(true);
  expect(stale({ extra: 1 })).toBe(true);
  expect(stale({}, { ...confirmed, ownerActive: true })).toBe(true);
  expect(evidenceNeedsConfirmation({ ...current, seq: 41 }, confirmed)).toBe(true);
  expect(stale({ inputs: [{ ...links[0]!, note: "x" }] })).toBe(true);
  expect(evidenceNeedsConfirmation(Object.assign(Object.create({ x: 1 }), current), confirmed)).toBe(true);
  expect(evidenceNeedsConfirmation(new Map(Object.entries(current)), confirmed)).toBe(true);
  expect(evidenceNeedsConfirmation(current, { ...confirmed, [Symbol("x")]: 1 })).toBe(true);
});
it.each<[string, Record<string, unknown>]>([
  ["a null owner", { ownerPersonId: null }],
  ["a string owner", { ownerPersonId: "7" }],
  ["a zero owner", { ownerPersonId: 0 }],
  ["a fractional assignment revision", { assignmentRevision: 2.5 }],
  ["an unsafe assignment revision", { assignmentRevision: 2 ** 53 }],
  ["a negative assignment revision", { assignmentRevision: -2 }],
  ["a string active flag", { ownerActive: "true" }],
  ["a blank release", { releaseId: "   " }],
  ["an empty evidence key", { evidenceKey: "" }],
  ["a padded evidence key", { evidenceKey: " E1" }],
  ["no inputs", { inputs: [] }],
  ["inputs that are not a list", { inputs: { 0: links[0] } }],
  ["a sparse input list", { inputs: Object.assign([], { 0: links[0], 2: links[1] }) }],
  ["a null input", { inputs: [null] }],
  ["a duplicate pair", { inputs: [...links, links[0]] }],
  ["a duplicate pair at another revision", { inputs: [...links, { ...links[0]!, revision: 9 }] }],
  ["a padded store", { inputs: [{ ...links[0]!, store: "requirement " }, links[1]] }],
  ["a padded key", { inputs: [{ ...links[0]!, key: "\tF2" }, links[1]] }],
  ["a missing revision", { inputs: [{ store: "requirement", key: "F2" }] }],
  ["a zero revision", { inputs: [{ ...links[0]!, revision: 0 }, links[1]] }],
  ["a string revision", { inputs: [{ ...links[0]!, revision: "3" }, links[1]] }],
])("rejects %s on either side", (_, change) => {
  expect(stale(change)).toBe(true);
  expect(stale({}, { ...confirmed, ...change })).toBe(true);
  const signer = "ownerPersonId" in change ? { confirmedByPersonId: change.ownerPersonId } : {};
  expect(stale(change, { ...confirmed, ...change, ...signer })).toBe(true);
});
it.each([0, -1, 1.5, NaN, Infinity, 2 ** 53, "41", null])("rejects a bad sequence or signer %s", (bad) => {
  expect(stale({}, { ...confirmed, seq: bad })).toBe(true);
  expect(stale({}, { ...confirmed, confirmedByPersonId: bad })).toBe(true);
});
it("names the affected dependents in the evidence recheck only when the evidence is stale", () => {
  const recheck = (now: Record<string, unknown>) => {
    const f = structuredClone(jan12);
    f.evidence.push({ key: "E1", changedSinceValidation: stale(now), dependents: ["F2", "AC1"] });
    return freezeChecks(f).find((c) => c.id === "recheck");
  };
  expect(recheck({})).toEqual({ id: "recheck", label: "Evidence", pass: true, gaps: [] });
  expect(recheck({ assignmentRevision: 3 })).toMatchObject({
    pass: false,
    gaps: ["E1 needs confirmation for F2, AC1"],
  });
});

it("uses a current discovery result only for the discovery check", () => {
  const start = move("start_discovery", "sponsor", "2026-12-03");
  const ready = { ...dec3, popia: [], discoveryAllowed: true };
  expect(decideFlow("intake", start, ready)).toEqual(to("current_process"));
  expect(decideFlow("intake", start, { ...dec3, discoveryAllowed: false })).toMatchObject(guard);
  expect(decideFlow("intake", start, { ...ready, sensitiveDataPassed: false })).toMatchObject(guard);
});
