import { and, desc, eq, sql } from "drizzle-orm";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

function validEstimate(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && value.trim() === value &&
    !/[<>\p{Cc}]/u.test(value);
}

function decode(raw: string): string | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && Object.keys(value).length === 1 &&
      "estimate" in value && validEstimate(value.estimate)) return value.estimate;
  } catch {
    // A corrupt revision still owns its place in history.
  }
  return null;
}

export async function readScopingCost(store: Store, releaseId: string) {
  const t = store.t.scopingRecord;
  const [row] = await store.q.select({ revision: t.revision, record: t.record }).from(t)
    .where(and(eq(t.release_id, releaseId), eq(t.kind, "cost"), eq(t.key, "estimate")))
    .orderBy(desc(t.revision)).limit(1);
  return { revision: row?.revision ?? 0, estimate: row ? decode(row.record) : null };
}

export async function saveScopingCost(store: Store, directory: StaffDirectory, personId: number, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 5)
    throw new Error("Invalid scoping input");
  const { initiative, release, workspace, expected, estimate } = { ...input } as Record<string, unknown>;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) ||
    (workspace !== "live" && workspace !== "test") ||
    typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0 || expected >= 2147483647 ||
    !Number.isSafeInteger(personId) || personId <= 0)
    throw new Error("Invalid scoping target");
  if (!validEstimate(estimate)) throw new Error("Invalid cost estimate");
  const releaseId = initiative + "/" + release;

  const validate = async (tx: Store) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new Error("Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    if (!actor?.roles.includes("architect")) throw new Error("Architect required");
    const old = await readScopingCost(tx, releaseId);
    if (old.revision !== expected) throw new Error("Stale scoping revision");
    if (old.estimate === estimate) throw new Error("Duplicate scoping revision");
  };

  return jasperWrite(store, { directory }, { personId }, {
    name: "scoping.cost", owner: "record_scoping_cost", releaseId, target: releaseId + "/estimate", texts: { estimate },
    checkScreening: validate,
  }, async (tx, stamp) => {
    await validate(tx);
    const revision = expected + 1;
    await tx.q.insert(tx.t.scopingRecord).values({
      release_id: releaseId, kind: "cost", key: "estimate", revision, record: JSON.stringify({ estimate }),
      recorded_by: stamp.by, recorded_at: new Date().toISOString(),
    });
    return { revision };
  });
}
