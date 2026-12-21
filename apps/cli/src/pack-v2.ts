import { and, desc, eq, gte, sql } from "drizzle-orm";
import { freezeChecks, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";
import { planRead } from "./commands/plan.ts";
import type { Store } from "./db/store.ts";
import { checkReferenceVersion, getItem, referenceVersionCount } from "./items.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { jasperFacts } from "./release-facts.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { ioRouting, resolveActor, type StaffDirectory } from "./staff.ts";

type Release = { initiative: string; release: string };
type PlanLink = { key: string; id: string; revision: number };
type DocumentLink = {
  kind: "document";
  designated: true;
  document: string;
  version: number;
  condition: {
    key: string;
    step: 0 | 1 | 2 | 3;
    document: string;
    version: number;
    check: "exists_before_real_access";
  };
};
export type PackRecord = {
  text: string;
  lawfulGround: string;
  fields: string[];
  recipients: string[];
  staffRule: "SR-1" | "SR-2" | "SR-4" | "not_applicable";
  reviewer: string;
  evidence: DocumentLink | { kind: "plan"; requirement: PlanLink; criterion: PlanLink };
};
type Change = Release & { workspace: "live" | "test"; key: string } & (
  | { action: "record"; expected: string | null; record: PackRecord }
  | { action: "check"; expected: string }
);

function valid(ok: unknown, message = "Incomplete pack links"): asserts ok {
  if (!ok) throw new Error(message);
}
function named(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}
function complete(record: PackRecord) {
  return [record.text, record.lawfulGround, record.reviewer].every(named) &&
    [record.fields, record.recipients].every(a => Array.isArray(a) && a.length && a.every(named)) &&
    ["SR-1", "SR-2", "SR-4", "not_applicable"].includes(record.staffRule);
}

async function projectFor(s: Store, initiative: string, lock: boolean) {
  const { planningDetail: d, item, project } = s.t;
  const query = s.q.select({ project: item.project_id }).from(d)
    .innerJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, initiative));
  const rows = lock ? await lockIntakeRows(s, query) : await query;
  const id = rows[0]?.project;
  if (!id || rows.some(row => row.project !== id)) return null;
  const owner = s.q.select().from(project).where(eq(project.id, id));
  const [row] = lock ? await lockIntakeRows(s, owner) : await owner;
  return row && row.status !== "moving" ? id : null;
}

async function linked(s: Store, rel: Release, project: string | null, e: PackRecord["evidence"], lock: boolean) {
  if (!project || !e) return false;
  if (e.kind === "document") {
    const c = e.condition;
    if (e.designated !== true || !/^[1-9]\d*$/.test(e.document) || !Number.isSafeInteger(e.version) || !named(c?.key) ||
      ![0, 1, 2, 3].includes(c.step) || c.document !== e.document || c.version !== e.version ||
      c.check !== "exists_before_real_access") return false;
    const row = lock ? await checkReferenceVersion(s, e.document, e.version) : await getItem(s, e.document);
    return row?.id === e.document && row.type === "reference" && row.project_id === project &&
      (lock || await referenceVersionCount(s, e.document) + 1 === e.version);
  }
  if (e.kind !== "plan") return false;
  for (const [kind, ref] of [["requirement", e.requirement], ["criterion", e.criterion]] as const) {
    if (!named(ref?.id) || !named(ref.key)) return false;
    const row = await planRead(s, rel.initiative + ":" + ref.key);
    if (row.id !== ref.id || row.kind !== kind || row.release !== rel.release || row.project !== project ||
      row.revision !== ref.revision || (kind === "criterion" && row.covers !== e.requirement.key)) return false;
  }
  return true;
}

async function current(s: Store, releaseId: string) {
  const { packRevision: r, packReview: v } = s.t;
  const rows = await s.q.select({ revision: r, review: v }).from(r).leftJoin(v, eq(v.revision_id, r.id))
    .where(eq(r.release_id, releaseId)).orderBy(desc(r.revision));
  const seen = new Set<string>();
  return rows.filter(({ revision: { key } }) => !seen.has(key) && seen.add(key))
    .map(({ revision, review }) => ({ ...revision, record: JSON.parse(revision.record) as PackRecord, review }));
}

// The release row is locked by the caller, as it is during freeze and refusal.
async function editableSnapshot(tx: Store, releaseId: string) {
  const { packageSnapshot: snap, event } = tx.t;
  const [latest] = await tx.q.select().from(snap).where(eq(snap.release_id, releaseId)).orderBy(desc(snap.n)).limit(1);
  if (!latest) return true;
  const refusals = await tx.q.select().from(event)
    .where(and(eq(event.source, "jasper"), eq(event.type, "release.refused"), gte(event.ts, latest.frozen_at)));
  return refusals.some(row => {
    if (!row.payload || !row.actor?.startsWith("person:")) return false;
    try {
      const refusal = JSON.parse(row.payload);
      return refusal?.release === releaseId && refusal.snapshot === latest.id && named(refusal.reason);
    } catch {
      return false;
    }
  });
}

export async function writePackV2(s: Store, directory: StaffDirectory, personId: number, input: Change) {
  const change = structuredClone(input);
  const { initiative, release, workspace, key, action, expected } = change;
  valid(/^PRJ-\d+$|^TEST-\d+$/.test(initiative) && /^R\d+$/.test(release) && /^[CP]-[1-9]\d*$/.test(key) &&
    (action === "record" || action === "check") && Number.isSafeInteger(personId), "Invalid pack target");
  const releaseId = initiative + "/" + release;
  async function validate(tx: Store) {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    valid(person && row && row.smoke === null && !(await smokeSubject(tx, personId)) && workspace &&
      await releaseWorkspace(tx, initiative, release) === workspace && row.stage === 3 && row.state === "active" &&
      await editableSnapshot(tx, releaseId), "Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    valid(actor, "Active staff required");
    const items = await current(tx, releaseId);
    const old = items.find(item => item.key === key);
    valid((old?.id ?? null) === expected, "Stale pack revision");
    if (change.action === "check") {
      valid(old && !old.review && old.author !== "person:" + personId, "Requires independent unchecked revision");
      const route = await ioRouting(tx, directory);
      valid([...route.io, ...route.deputyIo].includes(actor.email), "Routed IO required");
    } else {
      valid(actor.roles.includes("pm"), "Assigned PM required");
      valid(old || key === key[0] + "-" + (items.filter(item => item.key[0] === key[0]).length + 1), "Invalid sequence");
      valid(!old || !Bun.deepEquals(old.record, change.record), "Duplicate revision");
    }
    const record = change.action === "record" ? change.record : old!.record;
    valid(complete(record));
    const project = await projectFor(tx, initiative, true);
    valid(await linked(tx, change, project, record.evidence, true));
    const e = record.evidence;
    if (e.kind === "document") for (const item of items) {
      const other = item.record.evidence;
      if (item.key !== key && other.kind === "document" && other.condition.key === e.condition.key &&
        !Bun.deepEquals(other.condition, e.condition))
        valid(!await linked(tx, change, project, other, false), "Conflicting step condition");
    }
    return (old?.revision ?? 0) + 1;
  }
  return jasperWrite(s, { directory }, { personId }, {
    name: "pack." + action, releaseId, target: releaseId + "/" + key, texts: change.action === "record" ? change.record : {},
    ...(action === "record" ? { owner: "record_pack_v2" } : { decision: "check_pack_v2_item" }),
    checkScreening: async tx => { await validate(tx); },
  }, async (tx, stamp) => {
    const revision = await validate(tx);
    const at = new Date().toISOString();
    if (change.action === "check") {
      await tx.q.insert(tx.t.packReview).values({ revision_id: change.expected, checked_by: stamp.by, at });
      return change.expected;
    }
    const id = crypto.randomUUID();
    await tx.q.insert(tx.t.packRevision).values({ id, release_id: releaseId, key, revision,
      record: JSON.stringify(change.record), author: stamp.by, at });
    return id;
  });
}

/** Internal evidence for the snapshot. Only check is suitable for a public summary. */
export async function packV2(s: Store, rel: Release) {
  const items = await current(s, rel.initiative + "/" + rel.release);
  const project = await projectFor(s, rel.initiative, false);
  const facts: ReleaseFacts = jasperFacts({ requirements: [], criteria: [], popia: [], questions: [], risks: [], scope: [] });
  // Include stale links too. A document moved back into the project can revive
  // a second definition of a condition that was reused while it was absent.
  const bindings = new Map<string, DocumentLink["condition"] | null>();
  for (const { record: { evidence } } of items) {
    if (evidence?.kind !== "document" || !evidence.condition) continue;
    const c = evidence.condition;
    const previous = bindings.get(c.key);
    bindings.set(c.key, previous === undefined || Bun.deepEquals(previous, c) ? c : null);
  }
  for (const { key, record, review } of items) {
    const e = record.evidence;
    const ok = complete(record) && (e?.kind !== "document" || !!bindings.get(e.condition?.key)) &&
      await linked(s, rel, project, e, false).catch(() => false);
    const list = key.startsWith("C-") ? facts.claims : facts.purposes;
    const item: ReleaseFacts["claims"][number] = {
      key, reviewer: record.reviewer, ioChecked: !!review && ok, linksComplete: ok,
    };
    list.push(item);
    if (!ok) continue;
    if (e.kind === "document") {
      const { key, step } = e.condition;
      item.evidence = { document: e.document, condition: key };
      if (!facts.conditions.some(c => c.key === key)) facts.conditions.push({ key, step });
    } else {
      const requirement = e.requirement.key, test = e.criterion.key;
      item.evidence = { requirement, test };
      if (!facts.requirements.some(r => r.key === requirement))
        facts.requirements.push({ key: requirement, priority: "could" });
      if (!facts.criteria.some(c => c.key === test)) facts.criteria.push({ key: test, covers: [requirement] });
    }
  }
  const result = freezeChecks(facts).find(c => c.id === "check-7")!;
  const gaps = [...result.gaps];
  if (!facts.claims.length) gaps.push("Pack needs plan claims");
  if (!facts.purposes.length) gaps.push("Pack needs purposes");
  return { items, facts: { claims: facts.claims, purposes: facts.purposes, conditions: facts.conditions },
    check: { ...result, gaps, pass: !gaps.length } };
}
