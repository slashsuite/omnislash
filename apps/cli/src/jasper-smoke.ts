import { and, eq, getTableColumns, inArray, isNull, sql, type SQL, type Column } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { lockJourney, journeySession } from "./jasper-signin.ts";
import { createRequest } from "./release-intake.ts";
import { releaseRegister } from "./releases.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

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

export function journeyFields(runId: string) {
  validateSmokeRunId(runId);
  const row = intake("", "", runId);
  return { workspace: "test" as const, title: initiative.title + " " + runId, business: initiative.business,
    problem: row.problem, whoToday: row.who_today, volume: row.volume, timePerItem: "",
    success: row.success, safeExample: "Test " + row.safe_example };
}

async function save(tx: Store, directory: StaffDirectory, personId: number, runId: string) {
  const i = tx.t.initiative;
  requireSafe(!(await tx.q.select().from(i).where(eq(i.smoke_run_id, runId))).length);
  const fields = journeyFields(runId);
  const result = await createRequest(tx, directory, { personId }, fields);
  requireSafe((await tx.q.update(i).set({ smoke_run_id: runId }).where(and(
    eq(i.key, result.key), eq(i.workspace, "test"), isNull(i.smoke_run_id),
  )).returning()).length === 1);
  await checkDependents(tx, result.key, result.releaseId);
  return { runId, ...result };
}

export function createSmokeRun(store: Store, directory: StaffDirectory, personId: number,
  afterCreate?: (tx: Store, run: SmokeRun) => Promise<void>) {
  return store.txn("Jasper smoke request", async tx => {
    requireSafe(await creator(tx) === personId);
    const run = await save(tx, directory, personId, journeySession().runId);
    await afterCreate?.(tx, run);
    return run;
  });
}

export function journeyRequest(store: Store, directory: StaffDirectory, token: string, domain: string,
  input?: Parameters<typeof createRequest>[3]) {
  return store.txn("Jasper journey", async tx => {
    const { personId, runId } = await lockJourney(tx, token, domain);
    const fields = journeyFields(runId);
    requireSafe(await resolveActor(tx, directory, { personId }));
    // Intake has no external sends. Exclude concurrent outbox writers until
    // both run-specific checks after persistence have passed.
    if (tx.kind === "postgres") {
      await (tx.q as unknown as { execute(statement: SQL): Promise<unknown> })
        .execute(sql`lock table ${tx.t.needsYou}, ${tx.t.mailOutbox} in share mode nowait`);
    }
    await checkNotifications(tx, runId, runId);
    if (!input) return fields;
    requireSafe(Object.keys(input).length === Object.keys(fields).length &&
      Object.entries(fields).every(([k, v]) => input[k as keyof typeof fields] === v));
    const result = await save(tx, directory, personId, runId);
    await lockJourney(tx, token, domain);
    return { key: result.key, releaseId: result.releaseId };
  });
}

export async function finishJourney(store: Store, runId: string) {
  const i = store.t.initiative;
  const roots = await store.q.select().from(i).where(eq(i.smoke_run_id, runId));
  const root = roots[0];
  if (!root) return null;
  try {
    const title = journeyFields(runId).title;
    const test = await releaseRegister(store, { workspace: "test" });
    requireSafe(test.rows.filter(r => r.title === title).length === 1 &&
      test.rows.some(r => r.title === title && r.id === root.key + "/R1" && r.stage === 1));
    const live = await releaseRegister(store, { workspace: "live" });
    requireSafe(root.title === title && !live.rows.some(r => r.initiative_key === root.key || r.title === title));
    return root.key;
  } finally {
    await cleanupSmokeRun(store, runId);
  }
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
  ];
  for (const check of checks) requireSafe(!(await check.limit(1)).length);
  await checkNotifications({ q, t }, key, id);
}

async function checkNotifications({ q, t }: Pick<Store, "q" | "t">, key: string, id: string) {
  const checks = [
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
    requireSafe(roots.length === 1);
    // Foreign keys take a key-share lock on their parent. For loose references
    // prevent phantoms explicitly and refuse immediately if a writer is active.
    if (tx.kind === "postgres") {
      const tables = [t.capability, t.capabilityNeed, t.planningDetail, t.archivePlanningDetail,
        t.popiaItem, t.popiaHistory, t.needsYou, t.mailOutbox];
      await (q as unknown as { execute(statement: SQL): Promise<unknown> })
        .execute(sql`lock table ${sql.join(tables, sql`, `)} in share mode nowait`);
    }
    for (const root of roots) {
      const { key, created_at: at } = root;
      requireSafe(root.workspace === "test" && root.seq > 0 && key === `TEST-${root.seq}`
        && (root.title === initiative.title || root.title === journeyFields(runId).title) && root.business === initiative.business);
      const releases = await locked(tx.kind, q.select().from(r).where(eq(r.initiative_key, key)));
      const release = releases[0];
      requireSafe(releases.length === 1 && release && release.id === `${key}/R1` && release.seq === 1
        && release.stage === 1 && release.state === "active" && release.opened_at === at
        && release.stage_entered_at === at && release.close_reason === null && release.closed_at === null);
      const [row] = await locked(tx.kind, q.select().from(a).where(eq(a.release_id, release.id)));
      const expected = intake(by, at, runId);
      if (root.title !== initiative.title) expected.safe_example = journeyFields(runId).safeExample;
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
