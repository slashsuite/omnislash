import { validPackReference } from "./pack-v2.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { checklist, POPIA } from "./popia.ts";
import { moveRelease } from "./releases.ts";
import { loadScoping, missingPackageParts } from "./scoping-facts.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { trackerId } from "./scoping-plan.ts";
import { isScopingTracker, trackerNames } from "./team.ts";
import { and, count, inArray, desc, eq, getTableColumns, isNull, max, min, ne, notExists, notInArray, or, sql } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { checkReferenceVersion, createItem, getItem } from "./items.ts";
import { jasperWrite, type WriteStamp, type WriteCaller } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { resolveItemId } from "./refs.ts";
import { mayDecide, resolveActor, type StaffDirectory } from "./staff.ts";

// Postgres holds both sides of the planning join through commit. SQLite already
// serializes writes with BEGIN IMMEDIATE. Comparisons don't need locks.
function readRows<T>(query: PromiseLike<T[]>, lock: boolean) {
  return lock ? (query as unknown as { for(mode: "share"): Promise<T[]> }).for("share") : query;
}

async function currentItems(s: Store, releaseId: string, freeze = false) {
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

function snapshotOwner(s: Store, releaseId: string, key: string, seq: number) {
  const { initiative: a, initiativeRelease: r, planningDetail: d, item, project: owner } = s.t;
  if (!/^(TEST|PRJ)-[0-9]+$/.test(key) || releaseId !== `${key}/R${seq}`) return undefined;
  const workspace = key.startsWith("TEST-") ? "test" : "live";
  const reserved = trackerId(workspace);
  const collision = s.q.select({ id: owner.id }).from(owner)
    .where(and(eq(owner.name, reserved), ne(owner.id, reserved)));
  const eligible = or(notInArray(owner.id, Object.keys(trackerNames)), and(
    eq(owner.id, reserved), eq(owner.name, reserved), notExists(collision),
    eq(owner.display_name, trackerNames[reserved]), eq(owner.kind, "side"), eq(owner.status, "active"),
    isNull(owner.team_name), isNull(owner.key), isNull(owner.git_remote),
  ));
  // Count every plan across releases, including rows with no usable project.
  const planning = s.q.select({ id: min(item.project_id) }).from(d)
    .leftJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, key))
    .having(and(eq(count(item.project_id), count()), eq(min(item.project_id), max(item.project_id))));
  return s.q.select({ id: owner.id }).from(owner)
    .innerJoin(a, and(eq(a.key, key), eq(a.workspace, workspace)))
    .innerJoin(r, and(eq(r.initiative_key, a.key), eq(r.id, releaseId), eq(r.seq, seq)))
    .where(and(inArray(owner.id, planning), ne(owner.id, ""), ne(owner.status, "moving"), eligible));
}

export async function listSnapshots(s: Store, releaseId: string) {
  const { initiativeRelease: r, packageSnapshot: p, snapshotItem: t, item: i } = s.t;
  const [release] = await s.q.select({ key: r.initiative_key, seq: r.seq }).from(r).where(eq(r.id, releaseId));
  if (!release) throw new AppError(`no release '${releaseId}'`);
  const owner = snapshotOwner(s, releaseId, release.key, release.seq);
  return s.q.select({ ...getTableColumns(p), doc_ref: i.ref, item_count: count(t.key) }).from(p)
    .leftJoin(i, and(eq(i.id, p.doc_item_id), owner ? inArray(i.project_id, owner) : sql`false`, eq(i.type, "reference")))
    .leftJoin(t, and(eq(t.snapshot_id, p.id), inArray(t.source, ["planning", "popia"])))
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

export type FreezeInput = { initiative: string; release: string; workspace: "live" | "test"; latest: number };
export const freezeDenied = "Only the assigned PM can freeze this package.";
const stale = "The package changed. Reload Scoping before trying again.";
export class FreezeRefusal extends Error {}

// Deputies can have freeze authority without planning edit access.
async function tracker(s: Store, initiative: string, workspace: FreezeInput["workspace"]) {
  const { planningDetail: d, item, project } = s.t;
  const rows = await lockIntakeRows(s, s.q.select({ project: item.project_id }).from(d)
    .innerJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, initiative)).orderBy(item.id));
  if (!rows.length) return null;
  const id = rows[0]?.project;
  if (!id || rows.some(row => row.project !== id)) throw new FreezeRefusal(stale);
  const reserved = Object.hasOwn(trackerNames, id);
  const [owner, other] = await lockIntakeRows(s, s.q.select().from(project)
    .where(reserved ? or(eq(project.id, id), eq(project.name, id)) : eq(project.id, id)));
  if (other || owner?.id !== id || owner.status === "moving" ||
    (reserved && (id !== trackerId(workspace) || !isScopingTracker(owner)))) throw new FreezeRefusal(stale);
  return id;
}

export async function freezeRelease(store: Store, directory: StaffDirectory, personId: number, input: FreezeInput) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 4 ||
    !Number.isSafeInteger(personId) || personId <= 0) throw new FreezeRefusal(stale);
  const { initiative, release, workspace, latest } = input;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) || (workspace !== "live" && workspace !== "test") ||
    !Number.isSafeInteger(latest) || latest < 0 || latest >= 2147483647) throw new FreezeRefusal(stale);
  const releaseId = initiative + "/" + release;
  return jasperWrite(store, { directory }, { personId }, {
    name: "snapshot.freeze", target: "release:" + releaseId, texts: {}, decision: "freeze", releaseId,
  }, async (tx, stamp) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r, packageSnapshot: f } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (tx.kind === "postgres") await checklist(tx, { initiative, release }, true);
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new FreezeRefusal(stale);
    const actor = await resolveActor(tx, directory, { personId }, { releaseId, decision: "freeze" });
    if (!actor || !mayDecide(actor, "freeze") || actor.accountable !== stamp.accountable) throw new FreezeRefusal(freezeDenied);
    const [last] = await q.select({ n: f.n }).from(f).where(eq(f.release_id, releaseId)).orderBy(desc(f.n)).limit(1);
    if ((last?.n ?? 0) !== latest) throw new FreezeRefusal(stale);

    // Generic non-scope plan edits only take row locks. Hold both sides of the
    // planning join before checking coverage and confirmed input revisions.
    const projectId = await tracker(tx, initiative, workspace);
    const records: Record<string, unknown> = {};
    const documents = new Map<string, number>();
    const view = await loadScoping(tx, initiative, release, personId, () => directory, directory, ({ pack, sr1, sr4 }) => {
      Object.assign(records, { pack: pack.items, "SR-1": sr1, "SR-4": sr4 });
      for (const { record: { evidence } } of pack.items)
        if (evidence?.kind === "document") documents.set(evidence.document, evidence.version);
    });
    if (!view || view.checks.length !== 13) throw new FreezeRefusal(stale);
    const open = view.checks.filter(check => !check.pass);
    if (open.length) throw new FreezeRefusal("Open checks: " + open.map(check => check.label).join(", ") + ".");
    const missing = missingPackageParts(view);
    if (missing.length) throw new FreezeRefusal(missing.join(" "));
    if (!projectId) throw new FreezeRefusal(stale);
    for (const [id, version] of documents) {
      if (!await validPackReference(tx, projectId, id, version, true)) throw new FreezeRefusal(stale);
    }
    const items = await currentItems(tx, releaseId, true);
    const body = items.map(item => item.key + " v" + item.revision + " " +
      (item.source === "planning" ? item.content.title : POPIA[item.key as keyof typeof POPIA])).join("\n");
    const doc = await createItem(tx, { projectId, type: "reference", title: "Package " + releaseId + " S-" + (latest + 1), body });
    const { measure, plans, cost, conditions, overlap, evidence } = view;
    if (!evidence?.rows.length) throw new FreezeRefusal(stale);
    Object.assign(records, { measure, plans, cost, conditions, overlap, evidence: { rows: evidence.rows } });
    const snapshot = await writeSnapshot(tx, stamp, { releaseId, doc, docVersion: 1, extra: [
      ...view.checks.map(content => ({ source: "check" as const, key: content.id, content })),
      ...Object.entries(records).map(([key, content]) => ({ source: "record" as const, key, content })),
    ] });
    await moveRelease(tx, releaseId, { fromStage: 3, toStage: 4 });
    return snapshot;
  });
}
