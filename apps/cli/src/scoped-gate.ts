import { desc, eq } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { jasperWrite, type WriteCaller } from "./jasper-write.ts";
import { listSnapshots, showSnapshot } from "./package-snapshot.ts";
import { moveRelease, RELEASE_STAGES } from "./releases.ts";
import type { StaffDirectory } from "./staff.ts";
import { freezeChecks, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";

type SnapshotItem = { source: string; key: string; content: Record<string, unknown> };
export type GateCheck = { id: string; label: string; state: "pass" | "gaps" | "not_recorded"; gaps: string[]; note?: string };

// Jasper keeps no record yet for these checks, so they are never shown as a pass.
const NOT_RECORDED = new Set(["check-5", "check-7", "check-8", "check-9", "check-10", "overlap", "recheck", "cost"]);

const text = (v: unknown) => typeof v === "string" && v ? v : undefined;
const num = (v: unknown) => typeof v === "number" ? v : undefined;
// Leave a field out rather than set it to undefined (exact optional properties).
const defined = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };

export function snapshotChecks(items: SnapshotItem[]): GateCheck[] {
  const plan = (kind: string) => items.filter(i => i.source === "planning" && i.content.kind === kind);
  const issue = (i: SnapshotItem) => ({
    key: i.key, open: i.content.status === "open", blocking: Boolean(i.content.blocking),
    ...defined({ owner: text(i.content.owner), due: text(i.content.due), testKey: text(i.content.test_key) }),
  });
  const requirements = plan("requirement").map(i => ({
    key: i.key, priority: (text(i.content.priority) ?? "must") as "must" | "should" | "could",
    ...defined({ scopeKey: text(i.content.scope_key), owner: text(i.content.owner), step: num(i.content.step) }),
  }));
  const steps = [...new Set(requirements.flatMap(r => r.step === undefined ? [] : [r.step]))]
    .map(step => ({ step, requiredConditions: [] }));
  const facts: ReleaseFacts = {
    provider: false, sponsorAssignedByCeo: false, sensitiveDataPassed: false, discoveryBudgetRecorded: false,
    popia: items.filter(i => i.source === "popia").map(i => {
      const d = i.content.decision;
      return { key: i.key, discovery: Boolean(i.content.discovery),
        ...(d === "cleared" || d === "not_applicable" ? { ioDecision: d } : {}) };
    }),
    processValidated: false, mapValidated: false, namesAndPlacesOnly: false, baseline: {},
    sr1: { used: false }, sr4: { used: false }, sr2Approved: false,
    questions: plan("question").map(issue), risks: plan("risk").map(issue), sources: [],
    scope: plan("scope").map(i => {
      const state = i.content.scope_state;
      return { key: i.key, scopeState: state === "in" || state === "out" ? state : null };
    }),
    requirements,
    criteria: plan("criterion").map(i => ({ key: i.key, covers: text(i.content.covers) ? [text(i.content.covers)!] : [] })),
    claims: [], purposes: [], steps, conditions: [], scopeChangedOn: "", evidence: [], costRecorded: false,
    peopleConfirmed: false, usesProvider: false, providerTestsConfirmed: false, dependencies: [],
  };
  return freezeChecks(facts).map(({ id, label, pass, gaps }) => {
    if (NOT_RECORDED.has(id)) return { id, label, state: "not_recorded", gaps: [] };
    const row: GateCheck = { id, label, state: pass ? "pass" : "gaps", gaps };
    if (id === "check-1") row.note = "Sources are not recorded in Jasper yet.";
    return row;
  });
}

const GROUPS = ["scope", "requirement", "criterion", "question", "risk"] as const;

export async function scopedGateView(s: Store, releaseId: string) {
  const snapshots = await listSnapshots(s, releaseId);
  const r = s.t.initiativeRelease;
  const [row] = await s.q.select({ id: r.id, stage: r.stage, state: r.state }).from(r).where(eq(r.id, releaseId));
  const release = { ...row!, stage_name: RELEASE_STAGES[row!.stage] ?? "" };
  const atGate = release.stage === 4 && release.state === "active";
  const newest = snapshots[0];
  if (!newest) return { release: release, atGate, snapshot: null, groups: [], popia: [], checks: [], signing: { on: false } };
  const { items } = await showSnapshot(s, newest.id);
  const groups = GROUPS.map(kind => ({
    kind,
    items: items.filter(i => i.source === "planning" && i.content.kind === kind).map(i => ({
      key: i.key, title: String(i.content.title ?? ""),
      scope_state: kind === "scope" ? (text(i.content.scope_state) ?? null) : null,
    })),
  }));
  // The checked summary only: never the evidence, reasons or who decided (personal data stays out).
  const popia = items.filter(i => i.source === "popia").map(i => ({
    key: i.key,
    applicable: i.content.applicable === null || i.content.applicable === undefined ? null : Boolean(i.content.applicable),
    decision: text(i.content.decision) ?? null,
    decided_role: text(i.content.decided_role) ?? null,
    decided_at: text(i.content.decided_at) ?? null,
  }));
  const { id, n, frozen_at, frozen_by, doc_ref, doc_version, item_count } = newest;
  return {
    release: release, atGate,
    snapshot: { id, n, frozen_at, frozen_by, doc_ref, doc_version, item_count: Number(item_count) },
    groups, popia, checks: snapshotChecks(items), signing: { on: false },
  };
}

export async function refusePlan(db: Store, deps: { directory?: StaffDirectory }, caller: WriteCaller,
  { releaseId, snapshotId, reason }: { releaseId: string; snapshotId: string; reason: string }) {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (!trimmed) throw new UsageError("A reason is required");
  return jasperWrite(db, deps, caller, {
    name: "release.refuse_plan", target: "release:" + releaseId, texts: { reason: trimmed },
    decision: "refuse_plan", releaseId,
  }, async (s, stamp) => {
    const p = s.t.packageSnapshot;
    const [newest] = await s.q.select({ id: p.id }).from(p).where(eq(p.release_id, releaseId))
      .orderBy(desc(p.n)).limit(1);
    if (!newest || newest.id !== snapshotId) throw new AppError(`${snapshotId} is not the newest snapshot of ${releaseId}`);
    const moved = await moveRelease(s, releaseId, { fromStage: 4, toStage: 3 });
    await s.q.insert(s.t.event).values({
      ts: nowIso(), source: "jasper", type: "release.refused", actor: stamp.by,
      payload: JSON.stringify({ release: releaseId, snapshot: snapshotId, reason: trimmed, accountable: stamp.accountable }),
    });
    return moved;
  });
}
