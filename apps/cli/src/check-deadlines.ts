import { and, desc, eq, max, sql } from "drizzle-orm";
import { intakeChecks, validDate, type Check } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { jasperChecks, jasperFacts } from "./release-facts.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string; workspace: "live" | "test"; area: "intake" | "scoping" };
export type DeadlineInput = Target & { check_id: string; expected: number; due_on: string | null };
type Deadline = { revision: number; due_on: string | null; overdue: boolean };
export type Deadlines = Target & { editable: boolean; rows: Record<string, Deadline> };

const facts = jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
const definitions = { intake: intakeChecks(facts), scoping: jasperChecks(facts) };

async function access(store: Store, directory: StaffDirectory, personId: number, target: Target, lock: boolean) {
  const { initiative, release, workspace, area } = target;
  const releaseId = initiative + "/" + release;
  const { q, t: { signinPerson: p, initiative: i, initiativeRelease: r } } = store;
  if (lock) {
    if (store.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(store, q.select().from(p).where(eq(p.id, personId)));
    if (!person) return null;
  }
  const query = q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
    .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId)));
  const [row] = lock ? await lockIntakeRows(store, query) : await query;
  if (!row || row.smoke !== null || await smokeSubject(store, personId) ||
    await releaseWorkspace(store, initiative, release) !== workspace) return null;
  const actor = await resolveActor(store, directory, { personId }, { releaseId });
  if (!actor) return null;
  return { editable: actor.roles.includes("pm") && row.state === "active" &&
    (area === "intake" ? row.stage === 1 : row.stage === 3 && (await scopingEdit(store, releaseId)).editable) };
}

export async function readDeadlines(store: Store, directory: StaffDirectory, personId: number,
  target: Target, checks: Check[], today: string): Promise<Deadlines | null> {
  const permission = await access(store, directory, personId, target, false);
  if (!permission || !checks.length) return null;
  const d = store.t.checkDeadline;
  const filter = and(eq(d.release_id, target.initiative + "/" + target.release), eq(d.area, target.area));
  const latestByCheck = store.q.select({ id: d.check_id, revision: max(d.revision).as("latest_revision") })
    .from(d).where(filter).groupBy(d.check_id).as("latest");
  const history = await store.q.select({ id: d.check_id, revision: d.revision, due_on: d.due_on }).from(d)
    .innerJoin(latestByCheck, and(eq(d.check_id, latestByCheck.id), eq(d.revision, latestByCheck.revision)))
    .where(filter);
  const rows: Record<string, Deadline> = {};
  for (const { id, pass } of checks) {
    const latest = history.find(row => row.id === id);
    const due_on = latest?.due_on ?? null;
    rows[id] = { due_on, revision: latest?.revision ?? 0, overdue: !pass && due_on !== null && due_on < today };
  }
  return { ...target, ...permission, rows };
}

export async function saveDeadline(store: Store, directoryFor: (store: Store) => StaffDirectory, personId: number, input: DeadlineInput) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 7) throw new Error("Invalid deadline");
  const { initiative, release, workspace, area, check_id, expected, due_on } = input;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) || (workspace !== "live" && workspace !== "test") ||
    (area !== "intake" && area !== "scoping") || !definitions[area].some(c => c.id === check_id) ||
    !Number.isSafeInteger(expected) || expected < 0 || expected >= 2147483647 ||
    (due_on !== null && (typeof due_on !== "string" || !validDate(due_on))) ||
    !Number.isSafeInteger(personId) || personId <= 0) throw new Error("Invalid deadline");
  const releaseId = initiative + "/" + release;
  const validate = async (tx: Store) => {
    if (!(await access(tx, directoryFor(tx), personId, { initiative, release, workspace, area }, true))?.editable)
      throw new Error("Deadline edit denied");
    const d = tx.t.checkDeadline;
    const [old] = await tx.q.select().from(d).where(and(eq(d.release_id, releaseId), eq(d.area, area),
      eq(d.check_id, check_id))).orderBy(desc(d.revision)).limit(1);
    if ((old?.revision ?? 0) !== expected) throw new Error("Stale deadline");
    if ((old?.due_on ?? null) === due_on) throw new Error("Duplicate deadline");
  };
  return jasperWrite(store, { directory: directoryFor(store) }, { personId }, {
    name: "check.deadline", releaseId, target: [releaseId, area, check_id].join("/"), texts: { due_on },
    checkScreening: validate,
  }, async tx => {
    await validate(tx);
    await tx.q.insert(tx.t.checkDeadline).values({ release_id: releaseId, area, check_id,
      revision: expected + 1, due_on, person_id: personId, recorded_at: new Date().toISOString() });
  });
}
