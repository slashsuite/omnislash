import { and, count, inArray, desc, eq, getTableColumns, max, ne, sql } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { checkReferenceVersion, getItem } from "./items.ts";
import { jasperWrite, type WriteStamp, type WriteCaller } from "./jasper-write.ts";
import { lockIntakeRows } from "./release-intake.ts";
import { resolveItemId } from "./refs.ts";
import type { StaffDirectory } from "./staff.ts";

// Postgres holds both sides of the planning join through commit. SQLite already
// serializes writes with BEGIN IMMEDIATE. Comparisons don't need locks.
function readRows<T>(query: PromiseLike<T[]>, lock: boolean) {
  return lock ? (query as unknown as { for(mode: "share"): Promise<T[]> }).for("share") : query;
}

export async function currentItems(s: Store, releaseId: string, freeze = false) {
  const [initiative, release] = releaseId.split("/");
  const { planningDetail: d, item: i, popiaItem: p } = s.t;
  const lock = freeze && s.kind === "postgres";
  const plans = await readRows(s.q.select({
    key: d.key, item_id: d.item_id, revision: d.revision, kind: d.kind, title: i.title, status: i.status,
    blocking: d.blocking, owner: d.owner, due: d.due, scope_state: d.scope_state, priority: d.priority,
    scope_key: d.scope_key, step: d.step, covers: d.covers, test_key: d.test_key, resolution: d.resolution,
  }).from(d).innerJoin(i, eq(i.id, d.item_id))
    .where(and(eq(d.initiative, initiative!), eq(d.release, release!), ne(d.kind, "action"))), lock);
  const checks = await readRows(s.q.select({
    key: p.pop_id, revision: p.revision, discovery: p.discovery, applicable: p.applicable, evidence: p.evidence,
    reason: p.reason, decision: p.decision, exception: p.exception, exception_evidence: p.exception_evidence,
    decided_by: p.decided_by, decided_role: p.decided_role, decided_at: p.decided_at,
  }).from(p).where(and(eq(p.initiative, initiative!), eq(p.release, release!))).orderBy(p.pop_id), lock);
  return [
    ...plans.map(({ key, item_id, revision, ...content }) => ({ source: "planning" as const, key, item_id, revision, content })),
    ...checks.map(({ key, revision, ...content }) => ({ source: "popia" as const, key, item_id: null, revision, content })),
  ];
}

export function freezeSnapshot(db: Store, deps: { directory?: StaffDirectory }, caller: WriteCaller,
  { releaseId, doc, docVersion }: { releaseId: string; doc: string; docVersion: number }) {
  return jasperWrite(db, deps, caller, {
    name: "snapshot.freeze", target: `release:${releaseId}`, texts: {}, decision: "freeze", releaseId,
  }, (s, stamp) => writeSnapshot(s, stamp, { releaseId, doc, docVersion }));
}

type Extra = { source: "check" | "record"; key: string; content: unknown };

// Called inside the decision transaction, which also owns the audit event.
export async function writeSnapshot(s: Store, stamp: WriteStamp,
  { releaseId, doc, docVersion, extra = [] }: { releaseId: string; doc: string; docVersion: number; extra?: Extra[] }) {
  const { initiativeRelease: r, packageSnapshot: p } = s.t;
  // Take the snapshot FK lock before the release, in the same order as Scoping edits.
  if (s.kind === "postgres") {
    const person = s.t.signinPerson;
    await lockIntakeRows(s, s.q.select({ id: person.id }).from(person).where(eq(person.id, stamp.personId!)), "key share");
  }
  // Serialize number allocation and stage changes on this release.
  const [active] = await s.q.update(r).set({ stage: sql`${r.stage}` })
    .where(and(eq(r.id, releaseId), eq(r.stage, 3), eq(r.state, "active"))).returning({ id: r.id });
  if (!active) throw new AppError(`${releaseId} is not an active release in Scoping`);
  const docId = await resolveItemId(s, doc);
  if (!docId || !await getItem(s, docId)) throw new AppError(`no doc '${doc}'`);
  await checkReferenceVersion(s, docId, docVersion);
  const [last] = await s.q.select({ n: max(p.n) }).from(p).where(eq(p.release_id, releaseId));
  const n = (last?.n ?? 0) + 1;
  const snapshot = {
    id: `${releaseId}/S-${n}`, release_id: releaseId, n, doc_item_id: docId, doc_version: docVersion,
    frozen_by: stamp.by, person_id: stamp.personId!, frozen_at: nowIso(),
  };
  await s.q.insert(p).values(snapshot);
  const items = await currentItems(s, releaseId, true);
  const rows = [...items, ...extra.map(row => ({ ...row, item_id: null, revision: 1 }))];
  for (let start = 0; start < rows.length; start += 100) {
    await s.q.insert(s.t.snapshotItem).values(rows.slice(start, start + 100).map(item => ({
      ...item, snapshot_id: snapshot.id, content: JSON.stringify(item.content),
    })));
  }
  return { ...snapshot, item_count: items.length };
}

export async function listSnapshots(s: Store, releaseId: string) {
  const { initiativeRelease: r, packageSnapshot: p, snapshotItem: t, item: i } = s.t;
  const [release] = await s.q.select({ id: r.id }).from(r).where(eq(r.id, releaseId));
  if (!release) throw new AppError(`no release '${releaseId}'`);
  return s.q.select({ ...getTableColumns(p), doc_ref: i.ref, item_count: count(t.key) }).from(p)
    .leftJoin(i, eq(i.id, p.doc_item_id)).leftJoin(t, and(eq(t.snapshot_id, p.id), inArray(t.source, ["planning", "popia"])))
    .where(eq(p.release_id, releaseId)).groupBy(p.id, i.ref).orderBy(desc(p.n));
}

const order = (a: {source: string; key: string}, b: {source: string; key: string}) =>
  a.source.localeCompare(b.source) || a.key.localeCompare(b.key, "en", { numeric: true });

export async function showSnapshot(s: Store, id: string) {
  const { packageSnapshot: p, snapshotItem: t } = s.t;
  const [snapshot] = await s.q.select().from(p).where(eq(p.id, id));
  if (!snapshot) throw new AppError(`no snapshot '${id}'`);
  const rows = await s.q.select().from(t).where(eq(t.snapshot_id, id));
  const items = rows.sort(order).map(row => {
    try {
      return { ...row, content: JSON.parse(row.content) as Record<string, unknown> };
    } catch (error) {
      // An unreadable staff record leaves its gate check unrecorded.
      if (row.source !== "record" || !["SR-1", "SR-4"].includes(row.key)) throw error;
      return { ...row, content: {} as Record<string, unknown> };
    }
  });
  return { ...snapshot, items };
}

export async function compareSnapshot(s: Store, id: string, keys: string[] = []) {
  const { release_id, items } = await showSnapshot(s, id);
  const frozen = new Map(items.filter(i => i.source === "planning" || i.source === "popia").map(item => [item.key, item]));
  const current = new Map((await currentItems(s, release_id)).map(item => [item.key, item]));
  const selected = new Set(keys.length ? keys : [...frozen.keys(), ...current.keys()]);
  return [...selected].map(key => {
    const before = frozen.get(key), after = current.get(key);
    const item = before ?? after;
    if (!item) throw new AppError(`${key} is not in ${id} and is not an item of ${release_id}`);
    const status = !before ? "new" : !after ? "gone" : before.revision === after.revision ? "same" : "changed";
    return { key, source: item.source, status, frozen_revision: before?.revision ?? null, current_revision: after?.revision ?? null };
  }).sort(order);
}
