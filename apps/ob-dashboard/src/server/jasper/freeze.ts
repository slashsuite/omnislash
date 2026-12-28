import { and, desc, eq, or, sql } from "../../../../cli/src/db/orm.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { checkReferenceVersion, createItem } from "../../../../cli/src/items.ts";
import { smokeSubject } from "../../../../cli/src/jasper-signin.ts";
import { jasperWrite } from "../../../../cli/src/jasper-write.ts";
import { currentItems, writeSnapshot } from "../../../../cli/src/package-snapshot.ts";
import { checklist, POPIA } from "../../../../cli/src/popia.ts";
import { lockIntakeRows, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { moveRelease } from "../../../../cli/src/releases.ts";
import { loadScoping, missingPackageParts } from "../../../../cli/src/scoping-facts.ts";
import { scopingEdit } from "../../../../cli/src/scoping-guard.ts";
import { trackerId } from "../../../../cli/src/scoping-plan.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { mayDecide, resolveActor, type StaffDirectory } from "../../../../cli/src/staff.ts";
import { isScopingTracker, trackerNames } from "../../../../cli/src/team.ts";

export type FreezeInput = { initiative: string; release: string; workspace: "live" | "test"; latest: number };
const denied = "Only the assigned PM can freeze this package.";
const stale = "The package changed. Reload Scoping before trying again.";
class Refusal extends Error {}

// Deputies can have freeze authority without planning edit access.
async function tracker(s: Store, initiative: string, workspace: FreezeInput["workspace"]) {
  const { planningDetail: d, item, project } = s.t;
  const rows = await lockIntakeRows(s, s.q.select({ project: item.project_id }).from(d)
    .innerJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, initiative)));
  const id = rows[0]?.project;
  if (!id || rows.some(row => row.project !== id)) throw new Refusal(stale);
  const reserved = Object.hasOwn(trackerNames, id);
  const [owner, other] = await lockIntakeRows(s, s.q.select().from(project)
    .where(reserved ? or(eq(project.id, id), eq(project.name, id)) : eq(project.id, id)));
  if (other || owner?.id !== id || owner.status === "moving" ||
    (reserved && (id !== trackerId(workspace) || !isScopingTracker(owner)))) throw new Refusal(stale);
  return id;
}

export async function freezeRelease(store: Store, directory: StaffDirectory, personId: number, input: FreezeInput) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 4 ||
    !Number.isSafeInteger(personId) || personId <= 0) throw new Refusal(stale);
  const { initiative, release, workspace, latest } = input;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) || (workspace !== "live" && workspace !== "test") ||
    !Number.isSafeInteger(latest) || latest < 0 || latest >= 2147483647) throw new Refusal(stale);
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
      !(await scopingEdit(tx, releaseId)).editable) throw new Refusal(stale);
    const actor = await resolveActor(tx, directory, { personId }, { releaseId, decision: "freeze" });
    if (!actor || !mayDecide(actor, "freeze") || actor.accountable !== stamp.accountable) throw new Refusal(denied);
    const [last] = await q.select({ n: f.n }).from(f).where(eq(f.release_id, releaseId)).orderBy(desc(f.n)).limit(1);
    if ((last?.n ?? 0) !== latest) throw new Refusal(stale);

    const records: Record<string, unknown> = {};
    const documents = new Map<string, number>();
    const view = await loadScoping(tx, initiative, release, personId, () => directory, directory, ({ pack, sr1, sr4 }) => {
      Object.assign(records, { pack: pack.items, "SR-1": sr1, "SR-4": sr4 });
      for (const { record: { evidence } } of pack.items)
        if (evidence?.kind === "document") documents.set(evidence.document, evidence.version);
    });
    if (!view || view.checks.length !== 13) throw new Refusal(stale);
    const open = view.checks.filter(check => !check.pass);
    if (open.length) throw new Refusal("Open checks: " + open.map(check => check.label).join(", ") + ".");
    const missing = missingPackageParts(view);
    if (missing.length) throw new Refusal(missing.join(" "));
    const projectId = await tracker(tx, initiative, workspace);
    for (const [id, version] of documents) {
      if ((await checkReferenceVersion(tx, id, version)).project_id !== projectId) throw new Refusal(stale);
    }
    const items = await currentItems(tx, releaseId, true);
    const body = items.map(item => item.key + " v" + item.revision + " " +
      (item.source === "planning" ? item.content.title : POPIA[item.key as keyof typeof POPIA])).join("\n");
    const doc = await createItem(tx, { projectId, type: "reference", title: "Package " + releaseId + " S-" + (latest + 1), body });
    const { measure, plans, cost, conditions, overlap, evidence } = view;
    if (!evidence?.rows.length) throw new Refusal(stale);
    Object.assign(records, { measure, plans, cost, conditions, overlap, evidence: { rows: evidence.rows } });
    const snapshot = await writeSnapshot(tx, stamp, { releaseId, doc, docVersion: 1, extra: [
      ...view.checks.map(content => ({ source: "check" as const, key: content.id, content })),
      ...Object.entries(records).map(([key, content]) => ({ source: "record" as const, key, content })),
    ] });
    await moveRelease(tx, releaseId, { fromStage: 3, toStage: 4 });
    return snapshot;
  });
}

export async function writeFreeze(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: FreezeInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await freezeRelease(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    if (error instanceof Refusal) return { error: error.message };
    if (error instanceof Error && ["Decision role required", "not an active staff member"].includes(error.message))
      return { error: denied };
    return { error: "Could not confirm the freeze. Reload Scoping before trying again." };
  }
}
