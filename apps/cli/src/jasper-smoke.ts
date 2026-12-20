import { and, eq, getTableColumns, inArray, isNull, like, or, sql, type SQL, type Column } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { jasperWrite } from "./jasper-write.ts";
import { createInitiative, openRelease } from "./releases.ts";
import type { StaffDirectory } from "./staff.ts";

export function validateSmokeRunId(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new UsageError("Expected a random smoke run UUID");
}

function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw new AppError("Unknown, changed or unsafe Jasper smoke run");
}

// SQLite transactions already hold BEGIN IMMEDIATE. The shared query type
// exposes the SQLite interface, so narrow to the Postgres locking clause here.
async function locked<T>(kind: Store["kind"], query: PromiseLike<T>) {
  if (kind === "postgres") return (query as unknown as { for(mode: "update"): Promise<T> }).for("update");
  return await query;
}

async function creator({ q, t, kind }: Store) {
  const p = t.signinPerson;
  const query = q.select().from(p).where(eq(p.google_sub, "jasper-smoke"));
  const [person] = await locked(kind, query);
  requireSafe(person?.hd && person.email === `jasper-smoke@${person.hd}`);
  return person.id;
}

const initiative = { title: "Synthetic label request", business: "Dispatch" };
function intake(by: string, at: string, runId: string) {
  return {
    problem: "Labels are handwritten", who_today: "Packers use pens", volume: "Daily",
    time_per_item: null, success: "Readable labels", safe_example: `Synthetic box ${runId}`,
    requested_by: by, updated_by: by, updated_at: at, revision: 1,
  };
}

type SmokeRun = { runId: string; key: string; releaseId: string };

// Only this server-side path can mark a root. Never accept a caller-supplied key to tag.
export function createSmokeRun(store: Store, directory: StaffDirectory, personId: number,
  afterCreate?: (tx: Store, run: SmokeRun) => Promise<void>) {
  const runId = crypto.randomUUID();
  return store.txn("Jasper smoke request", async tx => {
    requireSafe(await creator(tx) === personId);
    const run = await jasperWrite(tx, { directory }, { personId }, {
      name: "intake.request", target: "intake:new", texts: initiative,
    }, async (s, stamp) => {
      const root = await createInitiative(s, { ...initiative, workspace: "test" });
      const { id: releaseId } = await openRelease(s, root.key, { at: root.created_at });
      await s.q.insert(s.t.releaseIntake).values({
        release_id: releaseId, ...intake(stamp.by, root.created_at, runId),
      });
      const i = s.t.initiative;
      requireSafe((await s.q.update(i).set({ smoke_run_id: runId }).where(and(
        eq(i.key, root.key), eq(i.workspace, "test"), isNull(i.smoke_run_id),
      )).returning()).length === 1);
      return { runId, key: root.key, releaseId };
    });
    await afterCreate?.(tx, run);
    return run;
  });
}

async function checkDependents({ q, t }: Store, key: string, id: string) {
  const archive: Record<string, Column> = getTableColumns(t.archivePlanningDetail);
  const checks = [
    q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, key)),
    q.select().from(t.staffGrant).where(eq(t.staffGrant.release_id, id)),
    q.select().from(t.packageSnapshot).where(eq(t.packageSnapshot.release_id, id)),
    q.select().from(t.steeringDecision).where(eq(t.steeringDecision.release_id, id)),
    q.select().from(t.capability).where(eq(t.capability.proposal_initiative, key)),
    q.select().from(t.capabilityNeed).where(eq(t.capabilityNeed.initiative, key)),
    q.select().from(t.planningDetail).where(eq(t.planningDetail.initiative, key)),
    q.select().from(t.archivePlanningDetail).where(eq(archive.initiative!, key)),
    q.select().from(t.popiaItem).where(eq(t.popiaItem.initiative, key)),
    q.select().from(t.popiaHistory).where(eq(t.popiaHistory.initiative, key)),
    q.select({ id: t.heldInput.id }).from(t.heldInput).where(or(inArray(t.heldInput.target, [key, id]),
      like(t.heldInput.target, `${key}:%`), like(t.heldInput.target, `${id}:%`))),
    q.select().from(t.mailOutbox).where(inArray(t.mailOutbox.ref, [key, id])),
    q.select().from(t.needsYou).where(inArray(t.needsYou.ref, [key, id])),
  ];
  for (const check of checks) requireSafe(!(await check.limit(1)).length);
}

export async function cleanupSmokeRun(store: Store, runId: string) {
  validateSmokeRunId(runId);
  return store.txn("Clean Jasper smoke run", async tx => {
    const { q, t } = tx;
    const { initiative: i, initiativeRelease: r, releaseIntake: a } = t;
    const by = `person:${await creator(tx)}`;
    const roots = await locked(tx.kind, q.select().from(i).where(eq(i.smoke_run_id, runId)));
    requireSafe(roots.length);
    // Foreign keys take a key-share lock on their parent. For loose references
    // prevent phantoms explicitly and refuse immediately if a writer is active.
    if (tx.kind === "postgres") {
      const tables = [t.capability, t.capabilityNeed, t.planningDetail, t.archivePlanningDetail,
        t.popiaItem, t.popiaHistory, t.needsYou, t.mailOutbox, t.heldInput];
      await (q as unknown as { execute(statement: SQL): Promise<unknown> })
        .execute(sql`lock table ${sql.join(tables, sql`, `)} in share mode nowait`);
    }
    for (const root of roots) {
      const { key, created_at: at } = root;
      requireSafe(root.workspace === "test" && root.seq > 0 && key === `TEST-${root.seq}`
        && root.title === initiative.title && root.business === initiative.business);
      const releases = await locked(tx.kind, q.select().from(r).where(eq(r.initiative_key, key)));
      const release = releases[0];
      requireSafe(releases.length === 1 && release && release.id === `${key}/R1` && release.seq === 1
        && release.stage === 1 && release.state === "active" && release.opened_at === at
        && release.stage_entered_at === at && release.close_reason === null && release.closed_at === null);
      const [row] = await locked(tx.kind, q.select().from(a).where(eq(a.release_id, release.id)));
      const expected = intake(by, at, runId);
      requireSafe(row && Object.entries(expected).every(([k, v]) => row[k as keyof typeof expected] === v));
      await checkDependents(tx, key, release.id);
    }
    for (const { key } of roots) {
      const id = `${key}/R1`;
      requireSafe((await q.delete(a).where(eq(a.release_id, id)).returning()).length === 1);
      requireSafe((await q.delete(r).where(and(eq(r.id, id), eq(r.initiative_key, key))).returning()).length === 1);
      requireSafe((await q.delete(i).where(and(eq(i.key, key), eq(i.workspace, "test"), eq(i.smoke_run_id, runId))).returning()).length === 1);
    }
    return roots.length;
  });
}
