import { and, desc, eq, sql } from "drizzle-orm";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

const fallbackFields = ["action", "level", "afterStepThree", "owner"] as const;
const incidentFields = [
  "responsibleParty", "io", "deputyIo", "operator", "contain", "preserveEvidence", "routeToIo", "noticeDecision",
] as const;
type Fallback = Record<typeof fallbackFields[number], string>;
type Incident = Record<typeof incidentFields[number], string>;

function decode<K extends string>(raw: string | undefined, fields: readonly K[]): Record<K, string> | null {
  if (raw === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return parsePlan(value, fields);
}

function parsePlan<K extends string>(value: unknown, fields: readonly K[]): Record<K, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== fields.length)
    return null;
  const plan = { ...value } as Record<K, unknown>;
  for (const field of fields) {
    const text = plan[field];
    if (!Object.hasOwn(plan, field) || typeof text !== "string" || !text || text.trim() !== text) return null;
  }
  return plan as Record<K, string>;
}

async function latest(store: Store, releaseId: string, kind: "fallback" | "incident") {
  const t = store.t.scopingRecord;
  const [row] = await store.q.select({ revision: t.revision, record: t.record }).from(t)
    .where(and(eq(t.release_id, releaseId), eq(t.kind, kind), eq(t.key, "plan")))
    .orderBy(desc(t.revision)).limit(1);
  return row;
}

async function appointed(store: Store, directory: StaffDirectory, releaseId: string, email: string) {
  const actor = await resolveActor(store, directory, { email }, { releaseId });
  return actor?.email === email && actor.roles.includes("fallback_owner");
}

// Callers authorize the release. These facts depend on current appointments and are for live checks only.
export async function readScopingPlans(store: Store, releaseId: string, directory: StaffDirectory) {
  const f = await latest(store, releaseId, "fallback");
  const i = await latest(store, releaseId, "incident");
  let fallback: Fallback | null = decode(f?.record, fallbackFields);
  const incident: Incident | null = decode(i?.record, incidentFields);
  if (fallback && !await appointed(store, directory, releaseId, fallback.owner)) fallback = null;
  return {
    fallbackRevision: f?.revision ?? 0,
    incidentRevision: i?.revision ?? 0,
    fallback,
    incident,
    facts: {
      ...(fallback && { fallback: fallback.action, fallbackOwner: fallback.owner }),
      ...(incident && { incidentPlan: incident.contain }),
    },
  };
}

export async function saveScopingPlan(store: Store, directory: StaffDirectory, personId: number, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 6)
    throw new Error("Invalid scoping input");
  const { initiative, release, workspace, kind, expected, plan: value } = { ...input } as Record<string, unknown>;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) ||
    (workspace !== "live" && workspace !== "test") || (kind !== "fallback" && kind !== "incident") ||
    typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0 || expected >= 2147483647 ||
    !Number.isSafeInteger(personId) || personId <= 0)
    throw new Error("Invalid scoping target");
  const fallback = kind === "fallback" ? parsePlan(value, fallbackFields) : null;
  const plan = kind === "incident" ? parsePlan(value, incidentFields) : fallback;
  if (!plan) throw new Error("Invalid scoping plan");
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
    if (!actor?.roles.includes("pm")) throw new Error("Assigned PM required");
    const old = await latest(tx, releaseId, kind);
    if ((old?.revision ?? 0) !== expected) throw new Error("Stale scoping revision");
    if (fallback && !await appointed(tx, directory, releaseId, fallback.owner))
      throw new Error("Appointed fallback owner required");
    const previous = kind === "fallback" ? decode(old?.record, fallbackFields) : decode(old?.record, incidentFields);
    if (Bun.deepEquals(previous, plan)) throw new Error("Duplicate scoping revision");
  };

  return jasperWrite(store, { directory }, { personId }, {
    name: "scoping.plan", owner: "record_scoping_plan", releaseId, target: releaseId + "/" + kind, texts: plan,
    checkScreening: validate,
  }, async (tx, stamp) => {
    await validate(tx);
    const revision = expected + 1;
    await tx.q.insert(tx.t.scopingRecord).values({
      release_id: releaseId, kind, key: "plan", revision, record: JSON.stringify(plan),
      recorded_by: stamp.by, recorded_at: new Date().toISOString(),
    });
    return { revision };
  });
}
