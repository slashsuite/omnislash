import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

export type PrivacyAnswer = "yes" | "no" | "unsure";

function validAnswer(value: unknown): value is PrivacyAnswer {
  return value === "yes" || value === "no" || value === "unsure";
}

function decode(raw: string): PrivacyAnswer | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && Object.keys(value).length === 1 &&
      "answer" in value && validAnswer(value.answer)) return value.answer;
  } catch {
    // A corrupt revision still owns its place in history.
  }
  return null;
}

export async function readProductPrivacy(store: Store, releaseId: string) {
  const t = store.t.scopingRecord;
  const [row] = await store.q.select({ revision: t.revision, record: t.record }).from(t)
    .where(and(eq(t.release_id, releaseId), eq(t.kind, "product_privacy"), eq(t.key, "product")))
    .orderBy(desc(t.revision)).limit(1);
  const h = store.t.heldInput;
  const [hold] = await store.q.select({ id: h.id }).from(h).where(and(eq(h.state, "held"),
    gt(h.expires_at, new Date().toISOString()), inArray(h.target, [releaseId + "/product", releaseId + "/product:other"]))).limit(1);
  const revision = row?.revision ?? 0;
  const version = Buffer.from(JSON.stringify({ action: "product-privacy", releaseId, revision })).toString("base64url");
  return {
    reminder: "Will the finished product collect, use, store or share personal information? If yes, add a POPIA requirement before real data is used.",
    held: !!hold, revision, version, answer: row ? decode(row.record) : null,
  };
}

export async function saveProductPrivacy(store: Store, directory: StaffDirectory, personId: number, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 5)
    throw new Error("Invalid scoping input");
  const { initiative, release, workspace, version, answer } = { ...input } as Record<string, unknown>;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) ||
    (workspace !== "live" && workspace !== "test") ||
    typeof version !== "string" || !version ||
    !Number.isSafeInteger(personId) || personId <= 0)
    throw new Error("Invalid scoping target");
  if (!validAnswer(answer)) throw new Error("Invalid privacy answer");
  const releaseId = initiative + "/" + release;

  const validate = async (tx: Store, lock = true) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (lock && tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const people = q.select().from(p).where(eq(p.id, personId));
    const [person] = await (lock ? lockIntakeRows(tx, people) : people);
    const releases = q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId)));
    const [row] = await (lock ? lockIntakeRows(tx, releases) : releases);
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new Error("Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    if (!actor?.roles.includes("pm")) throw new Error("Assigned PM required");
    const old = await readProductPrivacy(tx, releaseId);
    if (old.held) throw new Error("held for review");
    if (old.version !== version || old.revision >= 2147483647) throw new Error("Stale scoping revision");
    if (old.answer === answer) throw new Error("Duplicate scoping revision");
    return old.revision;
  };

  await validate(store, false);
  return jasperWrite(store, { directory }, { personId }, {
    name: "scoping.product_privacy", owner: "record_product_privacy", releaseId, target: releaseId + "/product", texts: { answer },
    checkScreening: async tx => { await validate(tx); },
  }, async (tx, stamp) => {
    const revision = (await validate(tx)) + 1;
    await tx.q.insert(tx.t.scopingRecord).values({
      release_id: releaseId, kind: "product_privacy", key: "product", revision, record: JSON.stringify({ answer }),
      recorded_by: stamp.by, recorded_at: new Date().toISOString(),
    });
    return { revision };
  });
}
