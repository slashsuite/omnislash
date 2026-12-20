import { and, desc, eq, isNull } from "drizzle-orm";
import { intakeChecks, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { jasperWrite } from "./jasper-write.ts";
import { createInitiative, openRelease, RELEASE_STAGES } from "./releases.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Db = Parameters<typeof asStore>[0];
const required = ["title", "business", "problem", "whoToday", "volume", "success", "safeExample"] as const;
type Input = Record<typeof required[number], string> & { timePerItem?: string; workspace?: "live" | "test" };

export async function createRequest(db: Db, directory: StaffDirectory, caller: { personId: number }, input: Input, at = nowIso()) {
  for (const field of required) {
    if (typeof input?.[field] !== "string" || !input[field].trim()) throw new UsageError(`${field} is required`);
  }
  if (input.timePerItem !== undefined && typeof input.timePerItem !== "string") throw new UsageError("Invalid time per item");
  return jasperWrite(db, { directory }, { personId: caller.personId }, {
    name: "intake.request", target: "intake:new", texts: input,
  }, async (s, stamp) => {
    const { key } = await createInitiative(s, { title: input.title, business: input.business, workspace: input.workspace === undefined ? "live" : input.workspace });
    const { id: releaseId } = await openRelease(s, key, { at });
    await s.q.insert(s.t.releaseIntake).values({
      release_id: releaseId, problem: input.problem, who_today: input.whoToday, volume: input.volume,
      time_per_item: input.timePerItem?.trim() || null, success: input.success, safe_example: input.safeExample,
      requested_by: stamp.by, updated_by: stamp.by, updated_at: at, revision: 1,
    });
    return { key, releaseId };
  });
}

function facts(sponsor: boolean, recorded: boolean, items: Store["t"]["popiaItem"]["$inferSelect"][]): ReleaseFacts {
  return {
    sponsorAssignedByCeo: sponsor, sensitiveDataPassed: recorded, discoveryBudgetRecorded: false,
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
  const { q, t } = asStore(db);
  const { initiative: i, initiativeRelease: r, projectRole: role, popiaItem: p } = t;
  const [initiative] = await q.select().from(i).where(eq(i.key, key));
  if (!initiative) return { kind: "missing" } as const;
  const [release] = await q.select().from(r).where(and(eq(r.initiative_key, key),
    name === undefined ? undefined : eq(r.id, `${key}/${name}`))).orderBy(desc(r.seq)).limit(1);
  if (!release) return { kind: "missingRelease" } as const;
  const [request] = await q.select().from(t.releaseIntake).where(eq(t.releaseIntake.release_id, release.id));
  const [requester] = request ? await q.select({ name: t.signinPerson.name }).from(t.signinPerson)
    .where(eq(t.signinPerson.id, Number(request.requested_by.slice("person:".length)))) : [];
  const [sponsor] = await q.select({ email: role.email }).from(role)
    .where(and(eq(role.initiative_key, key), eq(role.role, "sponsor"), isNull(role.ended_at)));
  const items = await q.select().from(p).where(and(eq(p.initiative, key), eq(p.release, `R${release.seq}`), eq(p.discovery, 1)));
  return {
    kind: "ok" as const, initiative, release, stages: RELEASE_STAGES, request: request ?? null,
    requester: requester?.name ?? request?.requested_by ?? null, sponsor: sponsor?.email ?? null, checks: intakeChecks(facts(!!sponsor, !!request, items)),
  };
}
