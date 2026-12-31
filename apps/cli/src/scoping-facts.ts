import { readScopingEvidence } from "./scoping-evidence.ts";
import { readScopingStaffRules } from "./scoping-staff-rules.ts";
import { readScopingPack } from "./scoping-pack.ts";
import { readScopingOverlap } from "./scoping-overlap.ts";
import { readProductPrivacy } from "./scoping-privacy.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { readScopingCost } from "./scoping-cost.ts";
import { readScopingConditions } from "./scoping-conditions.ts";
import { readScopingPlans } from "./scoping-plans.ts";
import { and, eq, desc } from "drizzle-orm";
import { ioRouting, mayDecide, resolveActor, type StaffDirectory } from "./staff.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { POPIA } from "./popia.ts";
import { packV2 } from "./pack-v2.ts";
import { measureRecord } from "./measure-definition.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
// The Scoping page's read half: one release's scoping records and its freeze readiness. It only reads the store
// and builds the facts the shared release checks expect; the checks themselves live in platform/state-machine.
import { freezeChecks, coverageState, type Check } from "../../../platform/state-machine/src/release-checks.ts";
import { jasperChecks, jasperFacts } from "./release-facts.ts";
import { staffStatus } from "./staff-records.ts";
import { planList } from "./commands/plan.ts";
import type { Store } from "./db/store.ts";
import { RELEASE_STAGES } from "./releases.ts";

type Entry = { open: boolean; outcome?: string; key: string; title: string; owner?: string; due?: string };
type Issue = { overdue?: true; key: string; title: string; blocking: boolean; open: boolean; owner?: string; due?: string };

export type ScopingView = {
  header: { initiative: string; title: string; business: string; release: string; stage: number; stageName: string; state: string };
  scope: { key: string; title: string; scopeState: "in" | "out" | null; proposed?: true }[];
  scopeCounts: { total: number; in: number; out: number };
  requirements: { key: string; title: string; priority: "must" | "should" | "could"; state?: "proposed" | "to_confirm" | "confirmed"; scopeKey?: string; owner?: string; step?: number }[];
  criteria: { key: string; title: string; covers: string[] }[];
  questions: (Issue & { answer?: string; testKey?: string })[];
  actions: Issue[];
  risks: (Issue & { answer?: string })[];
  decisions: Entry[];
  signoffs: Entry[];
  popia: { key: string; discovery: boolean; decision: "cleared" | "not_applicable" | "adverse" | "open" }[];
  coverage: "draft" | "complete";
  measure?: Awaited<ReturnType<typeof measureRecord>>;
  overlap?: Omit<Awaited<ReturnType<typeof readScopingOverlap>>, "blocked" | "overlapOn"> & { canEdit: boolean };
  productPrivacy?: Awaited<ReturnType<typeof readProductPrivacy>> & { canEdit: boolean };
  cost?: Awaited<ReturnType<typeof readScopingCost>> & { canEdit: boolean };
  conditions?: Awaited<ReturnType<typeof readScopingConditions>> & { canEdit: boolean };
  plans?: Omit<Awaited<ReturnType<typeof readScopingPlans>>, "facts"> & { canEdit: boolean };
  staffRules?: NonNullable<Awaited<ReturnType<typeof readScopingStaffRules>>> | { available: false };
  pack?: NonNullable<Awaited<ReturnType<typeof readScopingPack>>>;
  evidence?: Awaited<ReturnType<typeof readScopingEvidence>>;
  freeze?: { canFreeze: boolean; latest: number; missing: string[]; frozen: boolean };
  checks: Check[];
};

const opt = <T,>(v: T | null | undefined) => (v === null || v === undefined || v === "" ? undefined : v);
// Drops the unset fields, so the result fits the checks' optional (never undefined) fields.
type Defined<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};
const omitEmpty = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Defined<T>;

export function missingPackageParts({ popia, scope, requirements }: Pick<ScopingView, "popia" | "scope" | "requirements">) {
  const missing: string[] = [];
  if (popia.length !== 14 || !Object.keys(POPIA).every(key => popia.some(item => item.key === key))) missing.push("Record all 14 POPIA items.");
  if (!scope.some(item => item.scopeState === "in")) missing.push("Mark at least one scope item In.");
  if (!requirements.length) missing.push("Add at least one requirement.");
  return missing;
}

export async function loadScoping(s: Store, initiative: string, release: string, planReaderId?: number,
  checkDirectory: (check: string) => StaffDirectory = () => staffDirectoryFor(s),
  directory = staffDirectoryFor(s),
  capture?: (records: { pack: Awaited<ReturnType<typeof packV2>>; sr1: Awaited<ReturnType<typeof staffStatus>>;
    sr4: Awaited<ReturnType<typeof staffStatus>> }) => void): Promise<ScopingView | null> {
  const { initiative: i, initiativeRelease: r, popiaItem: p } = s.t;
  const [rel] = await s.q.select({ id: r.id, stage: r.stage, state: r.state, stage_entered_at: r.stage_entered_at })
    .from(r).where(and(eq(r.initiative_key, initiative), eq(r.id, initiative + "/" + release)));
  if (!rel) return null;
  const [init] = await s.q.select({ title: i.title, business: i.business, smoke_run_id: i.smoke_run_id })
    .from(i).where(eq(i.key, initiative));
  if (!init) return null;
  const items = await planList(s, { initiative, release });
  const of = (kind: string) => items.filter((x) => x.kind === kind);
  const today = new Date().toISOString().slice(0, 10);
  const issue = (x: (typeof items)[number]): Issue => {
    const open = x.status !== "closed";
    return omitEmpty({
      key: x.key, title: x.title, blocking: x.blocking === 1, open, owner: opt(x.owner), due: opt(x.due),
      overdue: open && x.due && x.due < today ? true as const : undefined,
    });
  };
  const scope = of("scope").map((x): ScopingView["scope"][number] => ({
    key: x.key,
    title: x.title,
    ...(x.scope_state === "proposed" && { proposed: true }),
    scopeState: x.scope_state === "in" || x.scope_state === "out" ? x.scope_state : null,
  }));
  const requirements = of("requirement").map((x) =>
    omitEmpty({
      key: x.key,
      title: x.title,
      priority: (x.priority ?? "must") as "must" | "should" | "could",
      ...(x.scope_state === "proposed" || x.scope_state === "to_confirm" || x.scope_state === "confirmed"
        ? { state: x.scope_state } as const : {}),
      scopeKey: opt(x.scope_key),
      owner: opt(x.owner),
      step: opt(x.step),
    }),
  );
  const criteria = of("criterion").map((x) => ({ key: x.key, title: x.title, covers: x.covers ? [x.covers] : [] }));
  const questions = of("question").map((x) => omitEmpty({ ...issue(x), answer: opt(x.resolution), testKey: opt(x.test_key) }));
  const entries = (kind: "decision" | "signoff") => of(kind).map(x =>
    omitEmpty({ key: x.key, title: x.title, open: x.status !== "closed", outcome: opt(x.resolution), owner: opt(x.owner), due: opt(x.due) }));
  const risks = of("risk").map(x => omitEmpty({ ...issue(x), answer: opt(x.resolution) }));
  // Only the id, the discovery mark and the decision state: never the evidence or reasons behind them.
  const popiaRows = (await s.q.select({ key: p.pop_id, discovery: p.discovery, decision: p.decision })
    .from(p).where(and(eq(p.initiative, initiative), eq(p.release, release))))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  const popia = popiaRows.map((x) => ({
    key: x.key,
    discovery: x.discovery === 1,
    decision: (x.decision === "cleared" || x.decision === "not_applicable" || x.decision === "adverse" ? x.decision : "open") as ScopingView["popia"][number]["decision"],
  }));
  const facts = jasperFacts({
    popia: popia.map((x) =>
      omitEmpty({ key: x.key, discovery: x.discovery, ioDecision: x.decision === "cleared" || x.decision === "not_applicable" ? x.decision : undefined }),
    ),
    questions,
    risks,
    scope,
    requirements,
    criteria,
  });
  const measure = await measureRecord(s, rel.id, checkDirectory("check-5"));
  if (measure.definition) facts.measure = measure.definition;
  const sr1 = await staffStatus(s, rel.id, "SR-1");
  const sr4 = await staffStatus(s, rel.id, "SR-4");
  const pack = await packV2(s, { initiative, release }).catch(() => null);
  // Capture the exact check inputs on the server without attaching private records to the page.
  if (pack) capture?.({ pack, sr1, sr4 });
  let freeze: ScopingView["freeze"];
  let staffRules: ScopingView["staffRules"];
  let documentPack: ScopingView["pack"];
  let conditions: ScopingView["conditions"];
  let overlap: ScopingView["overlap"];
  let productPrivacy: ScopingView["productPrivacy"];
  let cost: ScopingView["cost"];
  let evidence: ScopingView["evidence"];
  let plans: ScopingView["plans"];
  if (planReaderId !== undefined) {
    const { facts: planFacts, ...pair } = await readScopingPlans(s, rel.id, checkDirectory("check-9"));
    Object.assign(facts, planFacts);
    const actor = await resolveActor(s, directory, { personId: planReaderId }, { releaseId: rel.id });
    let reader = !!actor?.roles.includes("pm");
    try {
      const route = await ioRouting(s, directory);
      reader ||= !!actor && [...route.io, ...route.deputyIo].includes(actor.email);
    } catch {
      // Only the assigned PM is known if routing is unavailable.
    }
    const unavailable = reader ? { available: false } as const : undefined;
    documentPack = await readScopingPack(s, directory, planReaderId, { initiative, release }, pack)
      .catch(() => unavailable) ?? undefined;
    staffRules = await readScopingStaffRules(s, directory, planReaderId, { initiative, release })
      .catch(() => unavailable) ?? undefined;
    const guard = await scopingEdit(s, rel.id);
    const canEdit = init.smoke_run_id === null && guard.editable;
    const decider = await resolveActor(s, directory, { personId: planReaderId }, { releaseId: rel.id, decision: "freeze" });
    const snapshots = s.t.packageSnapshot;
    const [last] = await s.q.select({ n: snapshots.n }).from(snapshots)
      .where(eq(snapshots.release_id, rel.id)).orderBy(desc(snapshots.n)).limit(1);
    freeze = { canFreeze: canEdit && !!decider && mayDecide(decider, "freeze"), latest: last?.n ?? 0,
      frozen: guard.frozen, missing: missingPackageParts({ popia, scope, requirements }) };
    if (pack?.items.length) {
      evidence = await readScopingEvidence(s, checkDirectory("recheck"), rel.id, pack, planReaderId, canEdit);
      facts.evidence = evidence.rows.map(({ key, changedSinceValidation, dependents }) =>
        ({ key, changedSinceValidation, dependents }));
    }
    plans = { ...pair, canEdit: canEdit && !!actor?.roles.includes("pm") };
    if (init.smoke_run_id === null) {
      if (actor && !await smokeSubject(s, planReaderId)) {
        const privacy = await readProductPrivacy(s, rel.id);
        productPrivacy = { ...privacy, canEdit: plans.canEdit && !privacy.held };
      }
      const { overlapOn, blocked, ...review } = await readScopingOverlap(s, initiative, release, rel.stage_entered_at);
      facts.scopeChangedOn = review.scopeChangedOn;
      if (overlapOn) facts.overlapOn = overlapOn;
      overlap = { ...review, canEdit: !blocked && plans.canEdit };
    }
    cost = { ...await readScopingCost(s, rel.id), canEdit: canEdit && !!actor?.roles.includes("architect") };
    const rollout = await readScopingConditions(s, rel.id, pack);
    conditions = { ...rollout, canEdit: rollout.available && plans.canEdit };
    if (rollout.current) {
      for (const step of facts.steps)
        step.requiredConditions = rollout.rows.filter(row => row.step === step.step).map(row => row.key);
      facts.conditions = rollout.rows;
    }
    facts.costRecorded = cost.estimate !== null;
  }
  const checks = jasperChecks(facts, sr1.revision && sr4.revision ? { sr1: sr1.fact, sr4: sr4.fact } : undefined);
  return {
    header: {
      initiative,
      title: init.title,
      business: init.business,
      release,
      stage: rel.stage,
      stageName: RELEASE_STAGES[rel.stage] ?? "",
      state: rel.state,
    },
    scope,
    scopeCounts: {
      total: scope.length,
      in: scope.filter((x) => x.scopeState === "in").length,
      out: scope.filter((x) => x.scopeState === "out").length,
    },
    requirements,
    criteria,
    questions,
    actions: of("action").map(issue),
    risks,
    decisions: entries("decision"),
    signoffs: entries("signoff"),
    popia,
    coverage: coverageState(facts),
    measure,
    ...(freeze && { freeze }),
    ...(staffRules && { staffRules }),
    ...(documentPack && { pack: documentPack }),
    ...(conditions && { conditions }),
    ...(overlap && { overlap }),
    ...(productPrivacy && { productPrivacy }),
    ...(cost && { cost }),
    ...(evidence && { evidence }),
    ...(plans && { plans }),
    // Pack condition bindings alone cannot establish rollout readiness.
    checks: checks.map(check => {
      if (check.id === "recheck" && evidence) return freezeChecks(facts).find(c => c.id === check.id)!;
      if (check.id === "check-10" && conditions?.current) return freezeChecks(facts).find(c => c.id === check.id)!;
      if (check.id !== "check-7" || !pack) return check;
      return pack.items.length ? pack.check : { ...check, gaps: [...check.gaps, ...pack.check.gaps] };
    }),
  };
}
