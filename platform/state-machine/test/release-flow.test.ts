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
it("starts discovery only with budget, clearance and sponsor authority", () => {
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
