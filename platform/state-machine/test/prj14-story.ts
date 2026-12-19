import type { MeasureDefinition, ReleaseFacts } from "../src/release-checks";

export const measure: MeasureDefinition = {
  register: "Every bond application with an ID copy",
  countRule: "App filled ID fields confirmed by consultant",
  measures: [
    {
      key: "time",
      unit: "min",
      day30: { success: { op: "<", value: 2 }, failure: { op: ">", value: 4 } },
      day90: { success: { op: "<", value: 1 }, failure: { op: ">", value: 3 } },
    },
    {
      key: "bounces",
      unit: "%",
      day30: { success: { op: "<", value: 3 }, failure: { op: ">=", value: 4 } },
      day90: { success: { op: "<", value: 1 }, failure: { op: ">=", value: 3 } },
    },
    {
      key: "adoption",
      unit: "%",
      day30: { success: { op: ">=", value: 70 }, failure: { op: "<", value: 50 } },
      day90: { success: { op: ">=", value: 90 }, failure: { op: "<", value: 60 } },
    },
  ],
  exclusions: [],
  qualityLimits: ["Fields fixed under 5%", "0 saves without confirmation"],
  sample: "60 timed cases",
  savingsFormula: "(6.1 - measured median) * eligible applications per month / 60",
  pmSigned: true,
  ownerSigned: true,
};
function rows<T>(n: number, make: (i: number) => T) {
  return Array.from({ length: n }, (_, i) => make(i + 1));
}
const documents = [5, 6, 8];
export const dec3: ReleaseFacts = {
  provider: false,
  sponsorAssignedByCeo: true,
  sensitiveDataPassed: true,
  overlapOn: "2026-12-03",
  discoveryBudgetRecorded: true,
  popia: rows(12, (i) => ({
    key: "POP-" + i,
    discovery: i <= 2,
    ...(i <= 2 ? { ioDecision: "cleared" as const } : {}),
  })),
  processValidated: false,
  mapValidated: false,
  namesAndPlacesOnly: true,
  baseline: {},
  sr1: { used: true },
  sr4: { used: true },
  sr2Approved: false,
  questions: [],
  risks: [],
  sources: [],
  scope: [],
  requirements: [],
  criteria: [],
  claims: [],
  purposes: [],
  steps: [],
  conditions: [],
  scopeChangedOn: "2026-12-03",
  evidence: [],
  costRecorded: false,
  peopleConfirmed: false,
  usesProvider: false,
  providerTestsConfirmed: false,
  dependencies: [],
};
export const dec19: ReleaseFacts = {
  ...dec3,
  processValidated: true,
  mapValidated: true,
  baseline: {
    method: "Timed cases",
    sample: "60 cases",
    source: "Work register",
    measuredBy: "Process owner",
    firstCollectionOn: "2026-12-08",
  },
  sr1: { used: true, approvedOn: "2026-12-07" },
  sources: [{ key: "register", known: true }],
};
export const jan12: ReleaseFacts = {
  ...dec19,
  measure,
  overlapOn: "2027-01-08",
  scopeChangedOn: "2027-01-08",
  costRecorded: true,
  questions: [{ key: "Q5", blocking: false, open: true, owner: "PM", due: "2027-02-20", testKey: "AC12" }],
  scope: rows(7, (i) => ({ key: "S" + i, scopeState: i <= 5 ? "in" : "out" })),
  requirements: rows(9, (i) => ({
    key: "F" + i,
    priority: i <= 4 ? "must" : i <= 6 ? "should" : "could",
    ...(i <= 6 ? { owner: "PM", scopeKey: "S" + Math.min(i, 5), step: i === 5 ? 2 : 1 } : {}),
  })),
  criteria: [1, 1, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6].map((n, i) => ({ key: "AC" + (i + 1), covers: ["F" + n] })),
  popia: dec3.popia.map((p) => ({ ...p, ioDecision: "cleared" })),
  claims: rows(8, (i) => ({
    key: "C-" + i,
    reviewer: i === 3 || i === 7 ? "architect" : "IO",
    ioChecked: true,
    linksComplete: true,
    evidence: documents.includes(i)
      ? { document: "doc" + i, condition: "check" + i }
      : { requirement: "F1", test: "AC1" },
  })),
  purposes: rows(2, (i) => ({
    key: "P-" + i,
    reviewer: "IO",
    ioChecked: true,
    linksComplete: true,
    evidence: { requirement: "F2", test: "AC4" },
  })),
  sr4: { used: true, approvedOn: "2027-01-12" },
  fallback: "Return to sheet",
  fallbackOwner: "PM",
  incidentPlan: "Incident plan v2",
  steps: [
    { step: 1, requiredConditions: documents.map((i) => "check" + i) },
    { step: 2, requiredConditions: [] },
  ],
  conditions: documents.map((i) => ({
    key: "check" + i,
    step: 1,
    owner: "IO",
    evidence: "doc" + i,
    passRule: "Present before real access",
    validity: "14 days",
  })),
};
export const jan9 = structuredClone(jan12);
delete jan9.requirements[5]!.step;
delete jan9.sr4.approvedOn;
for (const item of [...jan9.claims, ...jan9.purposes]) item.ioChecked = false;
export const jan13 = { ...jan12, snapshot: "S-9", packageSignedFor: "S-9" };
export const jan14 = { ...jan13, packSignedFor: "S-9" };
export const feb3 = { ...jan14, deadline: "2027-02-10", nextReviewOn: "2027-02-17" };
export const feb5 = {
  ...feb3,
  peopleConfirmed: true,
  dependencies: [
    { key: "app", date: "2027-02-12", dependsOn: ["service"] },
    { key: "service", date: "2027-02-10", dependsOn: [] },
  ],
};
