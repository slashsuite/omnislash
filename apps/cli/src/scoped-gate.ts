import { scopingEdit } from "./scoping-guard.ts";
import { and, desc, eq, gte } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { jasperWrite, type WriteCaller } from "./jasper-write.ts";
import { listSnapshots, showSnapshot } from "./package-snapshot.ts";
import { moveRelease, RELEASE_STAGES } from "./releases.ts";
import type { StaffDirectory } from "./staff.ts";
import { freezeChecks, validDate } from "../../../platform/state-machine/src/release-checks.ts";
import { jasperFacts, noDataGaps, UNRECORDED } from "./release-facts.ts";

type SnapshotItem = { source: string; key: string; content: Record<string, unknown> };
export type GateCheck = { id: string; label: string; state: "pass" | "gaps" | "not_recorded"; gaps: string[]; note?: string };

const text = (v: unknown) => typeof v === "string" && v ? v : undefined;
const num = (v: unknown) => typeof v === "number" ? v : undefined;

function staffFact(items: SnapshotItem[], key: string) {
  const record = items.find(item => item.source === "record" && item.key === key)?.content;
  const fact = record?.fact;
  if (!Number.isSafeInteger(record?.revision) || Number(record?.revision) < 1 ||
    !fact || typeof fact !== "object" || !("used" in fact) || typeof fact.used !== "boolean") return;
  if ("approvedOn" in fact) {
    if (!fact.used || typeof fact.approvedOn !== "string" || !validDate(fact.approvedOn)) return;
    return { used: true, approvedOn: fact.approvedOn };
  }
  return { used: fact.used };
}

export function snapshotChecks(items: SnapshotItem[]): GateCheck[] {
  const plan = (kind: string) => items.filter(i => i.source === "planning" && i.content.kind === kind);
  const issue = (i: SnapshotItem) => {
    const owner = text(i.content.owner), due = text(i.content.due), testKey = text(i.content.test_key);
    return {
      key: i.key, open: i.content.status === "open", blocking: Boolean(i.content.blocking),
      ...(owner && { owner }), ...(due && { due }), ...(testKey && { testKey }),
    };
  };
  const requirements = plan("requirement").map(i => {
    const scopeKey = text(i.content.scope_key), owner = text(i.content.owner), step = num(i.content.step);
    return {
      key: i.key, priority: (text(i.content.priority) ?? "must") as "must" | "should" | "could",
      ...(scopeKey && { scopeKey }), ...(owner && { owner }), ...(step !== undefined && { step }),
    };
  });
  const facts = jasperFacts({
    popia: items.filter(i => i.source === "popia").map(i => {
      const d = i.content.decision;
      return { key: i.key, discovery: Boolean(i.content.discovery),
        ...(d === "cleared" || d === "not_applicable" ? { ioDecision: d } : {}) };
    }),
    questions: plan("question").map(issue), risks: plan("risk").map(issue),
    scope: plan("scope").map(i => {
      const state = i.content.scope_state;
      return { key: i.key, scopeState: state === "in" || state === "out" ? state : null };
    }),
    requirements,
    criteria: plan("criterion").map(i => ({ key: i.key, covers: text(i.content.covers) ? [text(i.content.covers)!] : [] })),
  });
  const saved = new Map(items.filter(item => item.source === "check").map(item => [item.key, item.content]));
  const sr1 = staffFact(items, "SR-1"), sr4 = staffFact(items, "SR-4");
  const checks = freezeChecks(sr1 && sr4 ? { ...facts, sr1, sr4 } : facts);
  const complete = saved.size === checks.length && checks.every(c => saved.has(c.id));
  const missing = saved.size === 0 ? noDataGaps(facts) : undefined;
  return checks.map(({ id, label, pass, gaps }) => {
    const gap = missing?.get(id);
    if (gap) return { id, label, state: "not_recorded", gaps: [...gaps, gap] };
    if (complete && id !== "check-8") {
      const result = saved.get(id);
      if (typeof result?.pass !== "boolean" || !Array.isArray(result.gaps) ||
        !result.gaps.every(gap => typeof gap === "string")) return { id, label, state: "not_recorded", gaps: [] };
      pass = result.pass;
      gaps = result.gaps;
    } else if (complete ? !sr1 || !sr4 : UNRECORDED.has(id)) return { id, label, state: "not_recorded", gaps: [] };
    const row: GateCheck = { id, label, state: pass ? "pass" : "gaps", gaps };
    if (id === "check-1") row.note = "Sources are not recorded yet.";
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
  if (!newest) return { release: release, atGate, snapshot: null, groups: [], popia: [], checks: [] };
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
    groups, popia, checks: snapshotChecks(items),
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

export async function lastRefusal(s: Store, releaseId: string) {
  if (!(await scopingEdit(s, releaseId)).editable) return;
  const { packageSnapshot: p, initiativeRelease: r, event: e } = s.t;
  const [latest] = await s.q.select({ id: p.id, frozen: p.frozen_at, entered: r.stage_entered_at })
    .from(p).innerJoin(r, eq(p.release_id, r.id)).where(eq(r.id, releaseId)).orderBy(desc(p.n)).limit(1);
  if (!latest) return;
  const rows = await s.q.select({ actor: e.actor, payload: e.payload, date: e.ts }).from(e)
    .where(and(eq(e.source, "jasper"), eq(e.type, "release.refused"), gte(e.ts, latest.frozen), gte(e.ts, latest.entered)))
    .orderBy(desc(e.ts), desc(e.id));
  for (const { actor, payload, date } of rows) {
    if (!actor || !/^person:[1-9]\d*$/.test(actor) || !payload) continue;
    try {
      const event = JSON.parse(payload);
      if (event?.release === releaseId && event.snapshot === latest.id && typeof event.reason === "string" && event.reason.trim())
        return { reason: event.reason.trim(), date };
    } catch { /* Ignore malformed journal entries. */ }
  }
}
