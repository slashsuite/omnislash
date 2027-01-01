import { discoveryResult } from "./discovery-evidence.ts";
import { isRequestRef } from "./request-ref.ts";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { intakeChecks, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";
import { asStore, type Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { overlapRecord } from "./overlap.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { AppError, UsageError } from "./errors.ts";
import { jasperWrite } from "./jasper-write.ts";
import { createInitiative, openRelease, RELEASE_STAGES } from "./releases.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Db = Parameters<typeof asStore>[0];
const required = ["title", "business", "problem", "whoToday", "volume", "success", "safeExample"] as const;
type Input = Record<typeof required[number], string> & { timePerItem?: string; workspace?: "live" | "test" };

function validate(input: Input) {
  for (const field of required) {
    if (typeof input?.[field] !== "string" || !input[field].trim()) throw new UsageError(`${field} is required`);
  }
  if (input.timePerItem !== undefined && typeof input.timePerItem !== "string") throw new UsageError("timePerItem must be a string");
}

export async function requestRelease(s: Store, by: string, file: unknown) {
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new UsageError("Expected a JSON object");
  const extra = Object.keys(file).find(k => ![...required, "workspace", "timePerItem"].includes(k));
  if (extra !== undefined) throw new UsageError(`Unexpected request field: ${extra}`);
  const input = file as Input;
  const { workspace } = input;
  if (workspace !== "test" && workspace !== "live") throw new UsageError("workspace must be test or live");
  const p = s.t.signinPerson;
  const people = await s.q.select({ id: p.id }).from(p).where(eq(p.email, by.trim().toLowerCase())).limit(2);
  if (!people.length) throw new UsageError("No sign-in matches --by email");
  if (people.length > 1) throw new UsageError("Multiple sign-ins match --by email");
  if (await smokeSubject(s, people[0]!.id)) throw new UsageError("The smoke account cannot request projects");
  const caller = { personId: people[0]!.id, session: false } as const;
  const result = await createRequest(s, staffDirectoryFor(s), caller, input);
  return { ...result, workspace, path: `/projects/releases/${result.releaseId}/intake` };
}

export async function createRequest(db: Db, directory: StaffDirectory, caller: { personId: number; session?: false }, input: Input, at?: string) {
  validate(input);
  return jasperWrite(db, { directory }, { personId: caller.personId, session: caller.session }, {
    name: "intake.request", target: "intake:new", texts: input,
  }, async (s, stamp) => {
    if (caller.session === false) {
      const i = s.t.initiative;
      const rows = await s.q.select({ key: i.key, title: i.title }).from(i).where(eq(i.workspace, input.workspace!));
      const title = input.title.trim().toLowerCase();
      const existing = rows.find(row => row.title.trim().toLowerCase() === title);
      if (existing) throw new UsageError(`Title already exists in ${input.workspace}: ${existing.key}`);
    }
    const { key, created_at } = await createInitiative(s, { title: input.title, business: input.business, workspace: input.workspace === undefined ? "live" : input.workspace });
    at ??= created_at;
    const { id: releaseId } = await openRelease(s, key, { at });
    await s.q.insert(s.t.releaseIntake).values({
      release_id: releaseId, problem: input.problem, who_today: input.whoToday, volume: input.volume,
      time_per_item: input.timePerItem?.trim() || null, success: input.success, safe_example: input.safeExample,
      requested_by: stamp.by, updated_by: stamp.by, updated_at: at, revision: 1,
    });
    return { key, releaseId };
  });
}

// SQLite holds BEGIN IMMEDIATE. The shared query type omits PostgreSQL row locks.
export async function lockIntakeRows<T>(s: Store, query: PromiseLike<T>, mode: "key share" | "share" | "update" = "update") {
  if (s.kind === "postgres") return (query as unknown as { for(mode: "key share" | "share" | "update"): Promise<T> }).for(mode);
  return await query;
}

type Edit = { initiative: string; release: string; revision: number; fields: Omit<Input, "workspace"> };

async function editableRequest(s: Store, personId: number, key: string, release: string, lock: boolean) {
  const id = `${key}/${release}`;
  const { initiative: i, initiativeRelease: r, releaseIntake: a } = s.t;
  const query = s.q.select({ initiative: i, release: r, request: a }).from(i)
    .innerJoin(r, eq(r.initiative_key, i.key)).innerJoin(a, eq(a.release_id, r.id))
    .where(and(eq(i.key, key), eq(r.id, id)));
  const [row] = lock ? await lockIntakeRows(s, query) : await query;
  if (!row || row.initiative.smoke_run_id !== null || row.request.requested_by !== `person:${personId}`
    || !await releaseWorkspace(s, key, release) || await smokeSubject(s, personId))
    throw new UsageError("You cannot edit this request");
  if (row.release.state !== "active" || row.release.stage !== 1) throw new UsageError("This release is no longer in active Intake");
  return row;
}

export async function editIntake(s: Store, directory: StaffDirectory, person: { personId: number }, ref: string, patch: unknown) {
  if (!isRequestRef(ref)) throw new UsageError("Invalid request ref");
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new UsageError("Expected a JSON object");
  if (Object.keys(patch).some(k => ![...required, "timePerItem"].includes(k))) throw new UsageError("Unexpected request field");
  if (!await resolveActor(s, directory, { personId: person.personId })) throw new AppError("not an active staff member");
  const [key, release = "R1"] = ref.split("/");
  const initiative = key!;
  const { initiative: i, request: a } = await editableRequest(s, person.personId, initiative, release, false);
  const current = {
    title: i.title, business: i.business, problem: a.problem, whoToday: a.who_today,
    volume: a.volume, success: a.success, safeExample: a.safe_example, timePerItem: a.time_per_item ?? "",
  };
  const fields = { ...current, ...patch };
  validate(fields);
  // Match the dashboard form without rewriting whitespace in untouched answers.
  const changed: string[] = [];
  for (const k of [...required, "timePerItem"] as const) {
    const value = fields[k].trim();
    if (value === current[k].trim()) fields[k] = current[k];
    else {
      fields[k] = value;
      changed.push(k);
    }
  }
  const edit = { initiative, release, fields, revision: a.revision };
  const { revision } = changed.length ? await saveRequest(s, directory, person, edit) : edit;
  return { ref: a.release_id, revision, fields, changed, reviewReopened: changed.length > 0 };
}

export async function saveRequest(db: Db, directory: StaffDirectory, { personId }: { personId: number }, edit: Edit) {
  const { initiative: key, release, revision, fields } = edit;
  if (typeof key !== "string" || typeof release !== "string" || !Number.isSafeInteger(revision) || revision < 1)
    throw new UsageError("Invalid request version or release");
  validate(fields);
  if (Object.keys(fields).some(k => ![...required, "timePerItem"].includes(k)))
    throw new UsageError("Unexpected request field");
  const id = `${key}/${release}`;
  const stale = "This request changed. Reload before editing again.";
  async function check(s: Store, lock: boolean) {
    const row = await editableRequest(s, personId, key, release, lock);
    if (row.request.revision !== revision) throw new UsageError(stale);
    const changed = fields.title !== row.initiative.title || fields.business !== row.initiative.business;
    if (changed) {
      const r = s.t.initiativeRelease;
      const [other] = await s.q.select({ id: r.id }).from(r).where(and(eq(r.initiative_key, key), ne(r.id, id))).limit(1);
      if (other) throw new UsageError("Title and business are shared with another release and cannot be changed");
    }
    return changed;
  }
  await check(asStore(db), false);
  return jasperWrite(db, { directory }, { personId }, {
    name: "intake.edit", target: `intake:${id}`, texts: fields,
    async checkScreening(s) { await check(s, true); },
  }, async (s, stamp) => {
    const changed = await check(s, true);
    const { initiative: i, releaseIntake: a } = s.t;
    if (changed) await s.q.update(i).set({ title: fields.title, business: fields.business }).where(eq(i.key, key));
    const [saved] = await s.q.update(a).set({
      problem: fields.problem, who_today: fields.whoToday, volume: fields.volume,
      time_per_item: fields.timePerItem?.trim() || null, success: fields.success, safe_example: fields.safeExample,
      updated_by: stamp.by, updated_at: nowIso(), revision: revision + 1,
    }).where(and(eq(a.release_id, id), eq(a.revision, revision))).returning({ revision: a.revision });
    if (!saved) throw new UsageError(stale);
    return saved;
  });
}

function facts(sponsor: boolean, recorded: boolean, budget: boolean, overlapOn: string | undefined, items: Store["t"]["popiaItem"]["$inferSelect"][]): ReleaseFacts {
  return {
    sponsorAssignedByCeo: sponsor, sensitiveDataPassed: recorded, discoveryBudgetRecorded: budget,
    ...(overlapOn ? { overlapOn } : {}),
    popia: items.map(({ pop_id, decision }) => ({
      key: pop_id, discovery: true,
      ...(decision === "cleared" || decision === "not_applicable" ? { ioDecision: decision } : {}),
    })),
    provider: false, processValidated: false, mapValidated: false, namesAndPlacesOnly: false,
    baseline: {}, sr1: { used: false }, sr4: { used: false }, sr2Approved: false,
    questions: [], risks: [], sources: [], scope: [], requirements: [], criteria: [], claims: [],
    purposes: [], steps: [], conditions: [], scopeChangedOn: "", evidence: [], costRecorded: false,
    peopleConfirmed: false, usesProvider: false, providerTestsConfirmed: false, dependencies: [],
  };
}

/** Resolve only a canonical release belonging to the requested initiative. */
export async function releaseWorkspace(s: Store, key: string, name: string) {
  const { initiative: i, initiativeRelease: r } = s.t;
  const [row] = await s.q.select({ workspace: i.workspace, seq: r.seq }).from(i)
    .innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, key), eq(r.id, `${key}/${name}`)));
  if (!row || name !== `R${row.seq}`) return null;
  if (row.workspace === "test" && /^TEST-[0-9]+$/.test(key)) return "test";
  if (row.workspace === "live" && /^PRJ-[0-9]+$/.test(key)) return "live";
  return null;
}

export async function intakeView(db: Db, directory: StaffDirectory, personId: number, key: string, name?: string) {
  if (!await resolveActor(db, directory, { personId })) return { kind: "denied" } as const;
  const store = asStore(db);
  const { q, t } = store;
  const { initiative: i, initiativeRelease: r } = t;
  const [initiative] = await q.select().from(i).where(eq(i.key, key));
  if (!initiative) return { kind: "missing" } as const;
  const [release] = await q.select().from(r).where(and(eq(r.initiative_key, key),
    name === undefined ? undefined : eq(r.id, `${key}/${name}`))).orderBy(desc(r.seq)).limit(1);
  if (!release) return { kind: "missingRelease" } as const;
  const [request] = await q.select().from(t.releaseIntake).where(eq(t.releaseIntake.release_id, release.id));
  const review = await intakeEvidence(store, key, `R${release.seq}`, !!request, initiative.smoke_run_id === null);
  const role = t.projectRole;
  const [stakeholder] = await q.select({ role: role.role }).from(role)
    .where(and(eq(role.initiative_key, key), isNull(role.ended_at),
      inArray(role.role, ["business_owner", "process_owner", "data_owner"]))).limit(1);
  const history = await q.select().from(t.intakeDecision).where(eq(t.intakeDecision.release_id, release.id))
    .orderBy(desc(t.intakeDecision.revision));
  const people = [request?.requested_by, review.overlap?.recorded_by, ...history.map(h => h.signed_by)]
    .flatMap(by => by?.startsWith("person:") ? [Number(by.slice(7))] : []).filter(Number.isSafeInteger);
  const names = new Map((await q.select({ id: t.signinPerson.id, name: t.signinPerson.name }).from(t.signinPerson)
    .where(inArray(t.signinPerson.id, people))).map(person => [`person:${person.id}`, person.name]));
  const display = (by: string) => names.get(by) || by;
  return {
    kind: "ok" as const, initiative, release, stages: RELEASE_STAGES, request: request ?? null,
    requester: request ? display(request.requested_by) : null, sponsor: review.sponsor, hasStakeholders: !!stakeholder, checks: intakeChecks(review.facts),
    history: history.map(item => ({ ...item, signer: display(item.signed_by) })),
    checker: review.overlap ? display(review.overlap.recorded_by) : null, budget: review.budget, overlap: review.overlap, hold: review.hold,
  };
}

export async function intakeEvidence(store: Store, key: string, name: string, request: boolean, readOverlap = true) {
  const { q, t } = store;
  const { projectRole: role, popiaItem: p, intakeBudget: budgetTable } = t;
  const id = `${key}/${name}`;
  const [sponsor] = await q.select({ email: role.email }).from(role)
    .where(and(eq(role.initiative_key, key), eq(role.role, "sponsor"), isNull(role.ended_at)));
  const hold = await hasOpenHold(store, `intake:${id}`);
  const items = await q.select().from(p).where(and(eq(p.initiative, key), eq(p.release, name), eq(p.discovery, 1)));
  const result = await discoveryResult(store, { initiative: key, release: name });
  const [budget] = await q.select().from(budgetTable).where(eq(budgetTable.release_id, id));
  // Intake needs the latest PM check even if its matches have no decision yet.
  const overlap = readOverlap && await releaseWorkspace(store, key, name)
    ? (await overlapRecord(store, key, name, "intake")).latest : null;
  return {
    sponsor: sponsor?.email ?? null, hold, budget: budget ?? null, overlap,
    facts: {
      ...facts(!!sponsor, request && !hold, !!budget?.value.trim(), overlap?.checked_on, items),
      ...(result && { discoveryAllowed: result.allowed }),
    },
  };
}
