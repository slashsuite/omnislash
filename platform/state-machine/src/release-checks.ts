export type Check = { id: string; label: string; pass: boolean; gaps: string[] };
type Limit = { op: "<" | "<=" | ">" | ">="; value: number };
type Limits = { success?: Limit; failure?: Limit };
export type MeasureDefinition = {
  register?: string;
  countRule?: string;
  measures: { key: string; unit?: string; day30?: Limits; day90?: Limits }[];
  exclusions?: string[];
  qualityLimits?: string[];
  sample?: string;
  savingsFormula?: string;
  pmSigned: boolean;
  ownerSigned: boolean;
};
type Issue = { key: string; blocking: boolean; open: boolean; owner?: string; due?: string };
type PackItem = {
  key: string;
  ioChecked: boolean;
  reviewer?: string;
  // The pack adapter resolves lawful ground, fields, recipients and any staff rule.
  linksComplete: boolean;
  evidence?: { requirement: string; test: string } | { document: string; condition?: string };
};
type Dependency = { key: string; dependsOn: string[]; date?: string };
export type ReleaseFacts = {
  provider: boolean;
  sponsorAssignedByCeo: boolean;
  sensitiveDataPassed: boolean;
  overlapOn?: string;
  discoveryBudgetRecorded: boolean;
  popia: { key: string; discovery: boolean; ioDecision?: "cleared" | "not_applicable" }[];
  processValidated: boolean;
  mapValidated: boolean;
  namesAndPlacesOnly: boolean;
  baseline: { method?: string; sample?: string; source?: string; measuredBy?: string; firstCollectionOn?: string };
  sr1: { used: boolean; approvedOn?: string };
  sr4: { used: boolean; approvedOn?: string };
  sr2Approved: boolean;
  questions: (Issue & { testKey?: string })[];
  risks: Issue[];
  sources: { key: string; known: boolean }[];
  scope: { key: string; scopeState: "in" | "out" | null }[];
  requirements: {
    key: string;
    priority: "must" | "should" | "could";
    scopeKey?: string;
    owner?: string;
    step?: number;
  }[];
  criteria: { key: string; covers: string[] }[];
  measure?: MeasureDefinition;
  claims: PackItem[];
  purposes: PackItem[];
  fallback?: string;
  fallbackOwner?: string;
  incidentPlan?: string;
  steps: { step: number; requiredConditions: string[] }[];
  conditions: { key: string; step: number; owner?: string; evidence?: string; passRule?: string; validity?: string }[];
  scopeChangedOn: string;
  evidence: { key: string; changedSinceValidation: boolean; dependents: string[] }[];
  costRecorded: boolean;
  snapshot?: string;
  packageSignedFor?: string;
  packSignedFor?: string;
  peopleConfirmed: boolean;
  usesProvider: boolean;
  providerTestsConfirmed: boolean;
  dependencies: Dependency[];
  nextReviewOn?: string;
  deadline?: string;
};
export function validDate(s?: string): s is string {
  return (
    !!s &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function check(id: string, label: string, gaps: string[]): Check {
  return { id, label, pass: gaps.length === 0, gaps };
}
function need(ok: unknown, gap: string) {
  return ok ? [] : [gap];
}
function popiaGaps(items: ReleaseFacts["popia"]) {
  return items.flatMap((i) =>
    need(
      i.ioDecision === "cleared" || i.ioDecision === "not_applicable",
      i.key + " needs IO clearance or a signed exemption",
    ),
  );
}
export function intakeChecks(f: ReleaseFacts): Check[] {
  const discovery = f.popia.filter((i) => i.discovery);
  return [
    check("sponsor", "Sponsor", need(f.sponsorAssignedByCeo, "CEO must assign a sponsor")),
    check("sensitive", "Sensitive data", need(f.sensitiveDataPassed, "Sensitive data check must pass")),
    check("overlap", "PM overlap", need(validDate(f.overlapOn), "PM must record overlap")),
    check("budget", "Discovery budget", need(f.discoveryBudgetRecorded, "Sponsor must record the discovery budget")),
    check(
      "discovery",
      "Discovery POPIA",
      discovery.length ? popiaGaps(discovery) : ["PM must mark the POPIA items that discovery needs"],
    ),
  ];
}
export function baselineChecks(f: ReleaseFacts): Check[] {
  const b = f.baseline,
    approved = f.sr1.approvedOn;
  return [
    check("process", "Current process", need(f.processValidated, "Process owner must validate the process")),
    check("map", "Data map", need(f.mapValidated, "Data owner must validate the map")),
    check(
      "baseline",
      "Baseline",
      (["method", "sample", "source", "measuredBy"] as const).flatMap((k) => need(b[k]?.trim(), "Baseline needs " + k)),
    ),
    check(
      "sr1",
      "SR-1",
      need(
        validDate(approved) && validDate(b.firstCollectionOn) && approved <= b.firstCollectionOn,
        "SR-1 must be approved by first collection",
      ),
    ),
    check("content", "Map contents", need(f.namesAndPlacesOnly, "Data map must contain names and places only")),
  ];
}
export function measureDefinitionGaps(d?: MeasureDefinition): string[] {
  if (!d) return ["Missing measure definition"];
  const gaps = ["register", "countRule", "sample", "savingsFormula"] as const;
  const result = gaps.flatMap((k) => need(d[k]?.trim(), "Missing " + k));
  if (!Array.isArray(d.exclusions)) result.push("Missing exclusions");
  if (!Array.isArray(d.qualityLimits)) result.push("Missing quality limits");
  if (!d.measures.length) result.push("Missing team measure");
  for (const m of d.measures) {
    if (!m.unit?.trim()) result.push(m.key + " has no unit");
    for (const day of ["day30", "day90"] as const)
      for (const outcome of ["success", "failure"] as const) {
        const l = m[day]?.[outcome];
        if (!l || !["<", "<=", ">", ">="].includes(l.op) || !Number.isFinite(l.value))
          result.push([m.key, day, outcome, "needs a numeric limit"].join(" "));
      }
  }
  if (!d.pmSigned) result.push("Missing PM signature");
  if (!d.ownerSigned) result.push("Missing business owner signature");
  return result;
}
function coverageGaps(f: ReleaseFacts) {
  return f.requirements
    .filter((r) => r.priority !== "could")
    .flatMap((r) => [
      ...need(
        f.scope.some((s) => s.key === r.scopeKey && s.key.trim()),
        r.key + " has no scope",
      ),
      ...need(r.owner?.trim(), r.key + " has no owner"),
      ...need(
        f.criteria.some((c) => c.covers.includes(r.key)),
        r.key + " has no test",
      ),
      ...need(
        f.steps.some((s) => s.step === r.step),
        r.key + " has no rollout step",
      ),
    ]);
}
export function coverageState(f: ReleaseFacts) {
  return coverageGaps(f).length ? "draft" : "complete";
}
function issueGaps(f: ReleaseFacts) {
  const gaps = [...f.questions, ...f.risks].filter((i) => i.blocking && i.open).map((i) => i.key + " is blocking");
  for (const q of f.questions.filter((q) => !q.blocking)) {
    if (!q.owner?.trim()) gaps.push(q.key + " has no owner");
    if (!validDate(q.due)) gaps.push(q.key + " needs a due date");
    if (!q.testKey?.trim() || !f.criteria.some((c) => c.key === q.testKey)) gaps.push(q.key + " has no linked test");
  }
  return gaps.concat(f.sources.filter((s) => !s.known).map((s) => s.key + " is unknown"));
}
function packGaps(f: ReleaseFacts) {
  return [...f.claims, ...f.purposes].flatMap((i) => {
    const e = i.evidence;
    const linked =
      e &&
      ("document" in e
        ? e.document.trim() && e.condition?.trim() && f.conditions.some((c) => c.key === e.condition)
        : f.requirements.some((r) => r.key === e.requirement) &&
          f.criteria.some((c) => c.key === e.test && c.covers.includes(e.requirement)));
    return [
      ...need(i.ioChecked, i.key + " needs IO review"),
      ...need(i.reviewer?.trim(), i.key + " needs a reviewer"),
      ...need(i.linksComplete, i.key + " has incomplete links"),
      ...need(linked, i.key + " needs a requirement and test or document and step condition"),
    ];
  });
}
function conditionGaps(f: ReleaseFacts) {
  const gaps = f.steps.flatMap((s) =>
    s.requiredConditions.flatMap((key) =>
      need(
        f.conditions.some((c) => c.step === s.step && c.key === key),
        key + " missing from step " + s.step,
      ),
    ),
  );
  for (const c of f.conditions) {
    if (!f.steps.some((s) => s.step === c.step)) gaps.push(c.key + " has no step");
    for (const field of ["owner", "evidence", "passRule", "validity"] as const)
      if (!c[field]?.trim()) gaps.push(c.key + " needs " + field);
  }
  return gaps;
}
export function freezeChecks(f: ReleaseFacts): Check[] {
  return [
    check("check-1", "Questions, risks and sources", issueGaps(f)),
    check(
      "check-2",
      "Scope",
      f.scope.flatMap((s) => need(s.scopeState === "in" || s.scopeState === "out", s.key + " needs In or Out")),
    ),
    check(
      "check-3",
      "Acceptance criteria",
      f.requirements
        .filter((r) => r.priority !== "could" && !f.criteria.some((c) => c.covers.includes(r.key)))
        .map((r) => r.key + " has no acceptance criteria"),
    ),
    check("check-4", "Coverage", coverageGaps(f)),
    check("check-5", "Measure definition", f.provider ? [] : measureDefinitionGaps(f.measure)),
    check("check-6", "POPIA", popiaGaps(f.popia)),
    check("check-7", "Pack v2", packGaps(f)),
    check("check-8", "Staff rules", [
      ...need(!f.sr1.used || validDate(f.sr1.approvedOn), "SR-1 needs IO approval"),
      ...need(!f.sr4.used || validDate(f.sr4.approvedOn), "SR-4 needs IO approval"),
    ]),
    check("check-9", "Fallback and incident plans", [
      ...need(f.fallback?.trim(), "Missing fallback plan"),
      ...need(f.fallbackOwner?.trim(), "Missing fallback owner"),
      ...need(f.incidentPlan?.trim(), "Missing incident plan"),
    ]),
    check("check-10", "Step conditions", conditionGaps(f)),
    check(
      "overlap",
      "PM overlap",
      need(
        validDate(f.overlapOn) && validDate(f.scopeChangedOn) && f.overlapOn >= f.scopeChangedOn,
        "Record overlap after the latest scope change",
      ),
    ),
    check(
      "recheck",
      "Evidence",
      f.evidence
        .filter((e) => e.changedSinceValidation)
        .map((e) => e.key + " needs confirmation for " + e.dependents.join(", ")),
    ),
    check("cost", "Cost estimate", need(f.costRecorded, "Architect must record the cost estimate")),
  ];
}
export function signatureCheck(f: ReleaseFacts): Check[] {
  return [
    check("signatures", "Frozen snapshot", [
      ...need(f.snapshot?.trim() && f.packageSignedFor === f.snapshot, "Business owner must sign the frozen package"),
      ...need(f.snapshot?.trim() && f.packSignedFor === f.snapshot, "IO must sign pack v2 on the frozen snapshot"),
    ]),
  ];
}
export function dependencyCycle(deps: Dependency[]): string[] {
  const graph = new Map(deps.map((d) => [d.key, d.dependsOn]));
  const done = new Set<string>(),
    path: string[] = [];
  function visit(key: string): string[] {
    if (done.has(key)) return [];
    const index = path.indexOf(key);
    if (index >= 0) return path.slice(index);
    path.push(key);
    for (const next of graph.get(key) ?? []) {
      const cycle = visit(next);
      if (cycle.length) return cycle;
    }
    path.pop();
    done.add(key);
    return [];
  }
  for (const d of deps) {
    const cycle = visit(d.key);
    if (cycle.length) return cycle;
  }
  return [];
}
export function staffingChecks(f: ReleaseFacts): Check[] {
  const cycle = dependencyCycle(f.dependencies);
  return [
    check("people", "People", need(f.peopleConfirmed, "Confirm people")),
    check("provider", "Provider tests", need(!f.usesProvider || f.providerTestsConfirmed, "Confirm provider tests")),
    check(
      "dates",
      "Dependency dates",
      f.dependencies.flatMap((d) => need(validDate(d.date), d.key + " needs a date")),
    ),
    check("cycle", "Dependency cycle", need(!cycle.length, "Dependency cycle " + cycle.join(" → "))),
  ];
}
type Input = { store: string; key: string; revision: number };
type EvidenceSnapshot = {
  releaseId: string;
  evidenceKey: string;
  ownerPersonId: number;
  assignmentRevision: number;
  inputs: Map<string, Map<string, number>>;
};
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.trim() === v;
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
function exact(v: unknown, keys: string[]): Record<string, unknown> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return;
  const own = Reflect.ownKeys(v);
  if (own.length !== keys.length || !keys.every((k) => own.includes(k))) return;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d || !("value" in d)) return;
    out[k] = d.value;
  }
  return out;
}
// Store and key stay separate map levels, so no delimiter can make two pairs collide.
function inputMap(v: unknown): Map<string, Map<string, number>> | undefined {
  if (!Array.isArray(v) || v.length === 0) return;
  const stores = new Map<string, Map<string, number>>();
  for (let i = 0; i < v.length; i++) {
    if (!Object.hasOwn(v, i)) return;
    const input = exact(v[i], ["store", "key", "revision"]) as Input | undefined;
    if (!input || !text(input.store) || !text(input.key) || !positive(input.revision)) return;
    const keys = stores.get(input.store) ?? new Map<string, number>();
    if (keys.has(input.key)) return;
    stores.set(input.store, keys.set(input.key, input.revision));
  }
  return stores;
}
function snapshot(v: unknown, extra: string[]): (EvidenceSnapshot & Record<string, unknown>) | undefined {
  const base = ["releaseId", "evidenceKey", "ownerPersonId", "assignmentRevision", "inputs"];
  const s = exact(v, [...base, ...extra]);
  if (!s || !text(s.releaseId) || !text(s.evidenceKey)) return;
  if (!positive(s.ownerPersonId) || !positive(s.assignmentRevision)) return;
  const inputs = inputMap(s.inputs);
  return inputs && { ...s, inputs } as EvidenceSnapshot & Record<string, unknown>;
}
function sameInputs(a: EvidenceSnapshot["inputs"], b: EvidenceSnapshot["inputs"]) {
  if (a.size !== b.size) return false;
  for (const [store, keys] of a) {
    const other = b.get(store);
    if (!other || other.size !== keys.size) return false;
    for (const [key, revision] of keys) if (other.get(key) !== revision) return false;
  }
  return true;
}
/**
 * True when one evidence item needs a fresh confirmation: the recorded confirmation is missing or
 * malformed, or the owner, assignment or exact input revisions changed since it was signed. Only the
 * active owner's own signature on the current assignment and inputs keeps it confirmed.
 */
export function evidenceNeedsConfirmation(current: unknown, confirmed: unknown): boolean {
  const now = snapshot(current, ["ownerActive"]);
  const was = snapshot(confirmed, ["confirmedByPersonId", "seq"]);
  if (!now || !was || now.ownerActive !== true) return true;
  if (!positive(was.confirmedByPersonId) || !positive(was.seq)) return true;
  return !(
    now.releaseId === was.releaseId &&
    now.evidenceKey === was.evidenceKey &&
    now.ownerPersonId === was.ownerPersonId &&
    now.assignmentRevision === was.assignmentRevision &&
    was.confirmedByPersonId === now.ownerPersonId &&
    sameInputs(now.inputs, was.inputs)
  );
}
