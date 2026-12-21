import { and, eq } from "drizzle-orm";
import { decideFlow } from "../../../platform/state-machine/src/release-flow.ts";
import type { Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { addOverlapCheck, addOverlapMatch } from "./overlap.ts";
import { intakeEvidence, releaseWorkspace } from "./release-intake.ts";
import { moveRelease, setReleaseState } from "./releases.ts";
import { mayDecide, ownsWrite, resolveActor, type StaffDirectory } from "./staff.ts";

type Outcome = Store["t"]["intakeDecision"]["$inferSelect"]["outcome"];
export type ReviewAction =
  | { type: Outcome; reason?: string }
  | { type: "budget"; value: string }
  | { type: "check"; checkedOn: string; dueOn: string }
  | { type: "match"; checkId: number; kind: "project" | "capability"; target: string; note: string; recordedOn: string };

type Review = {
  initiative: string; release: string; workspace: "live" | "test"; revision: number; action: ReviewAction;
};

// The SQLite transaction already holds BEGIN IMMEDIATE. Store's shared query type omits FOR UPDATE.
async function lock<T>(s: Store, query: PromiseLike<T>) {
  return s.kind === "postgres" ? (query as unknown as { for(mode: "update"): Promise<T> }).for("update") : await query;
}

export async function reviewIntake(s: Store, directory: StaffDirectory, { personId }: { personId: number }, input: Review) {
  const { initiative, release, workspace, revision, action } = input;
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof initiative !== "string" || typeof release !== "string"
    || !["live", "test"].includes(workspace) || !["budget", "check", "match", "start_discovery", "send_back", "reject"].includes(action?.type))
    throw new UsageError("Invalid Intake review");
  const releaseId = `${initiative}/${release}`;
  const caller = { personId };
  const decision = action.type === "budget" || action.type === "check" || action.type === "match" ? undefined : action.type;
  const owner = action.type === "budget" ? "discovery_budget" : "record_overlap";
  async function current(tx: Store) {
    const { q, t } = tx;
    const { initiative: i, initiativeRelease: r, releaseIntake: a, intakeDecision: d, popiaItem: p } = t;
    const [row] = await lock(tx, q.select({ initiative: i, release: r, request: a }).from(i)
      .innerJoin(r, eq(r.initiative_key, i.key)).innerJoin(a, eq(a.release_id, r.id))
      .where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (!row || row.initiative.smoke_run_id !== null || await releaseWorkspace(tx, initiative, release) !== workspace)
      throw new UsageError("Invalid Intake release");
    if (row.release.stage !== 1 || row.release.state !== "active") throw new UsageError("Active Intake required");
    if (row.request.revision !== revision) throw new UsageError("Stale request revision. Reload Intake.");
    const [signed] = await q.select().from(d).where(and(eq(d.release_id, releaseId), eq(d.revision, revision)));
    if (signed) throw new UsageError("Already signed. Waiting for a corrected request.");
    const [person] = await lock(tx, q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personId)));
    if (!person || await smokeSubject(tx, personId)) throw new UsageError("Invalid session");
    if (tx.kind === "postgres") {
      await lock(tx, q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, initiative)));
      await lock(tx, q.select().from(t.staffRole).where(eq(t.staffRole.email, person.email)));
      await lock(tx, q.select().from(t.staffGrant).where(eq(t.staffGrant.grantee, person.email)));
      await lock(tx, q.select().from(p).where(and(eq(p.initiative, initiative), eq(p.release, release))));
    }
    const actor = await resolveActor(tx, directory, caller, { releaseId, ...(decision && { decision }) });
    if (!actor || !(decision ? mayDecide(actor, decision) : ownsWrite(actor, owner)))
      throw new UsageError("Current assignment required");
    const evidence = await intakeEvidence(tx, initiative, release, true);
    if (evidence.hold) throw new UsageError("Resolve the open hold before reviewing Intake");
    if (action.type === "match" && action.checkId !== evidence.overlap?.id)
      throw new UsageError("Select the latest Intake check");
    return { actor, facts: evidence.facts };
  }
  const guard = async (tx: Store) => { await current(tx); };
  const scope = { initiative, release };
  if (action.type === "check") {
    const { checkedOn, dueOn } = action;
    if (typeof checkedOn !== "string" || typeof dueOn !== "string") throw new UsageError("Dates required");
    await addOverlapCheck(s, directory, caller, { ...scope, stage: "intake", checkedOn, dueOn }, guard);
    return;
  }
  if (action.type === "match") {
    const { checkId, kind, target, note, recordedOn } = action;
    if (!Number.isSafeInteger(checkId) || typeof target !== "string" || typeof note !== "string" || typeof recordedOn !== "string")
      throw new UsageError("Invalid match");
    await addOverlapMatch(s, directory, caller, { ...scope, checkId, kind, target, note, recordedOn }, guard);
    return;
  }
  const text = action.type === "budget" ? action.value : action.reason ?? "";
  if (typeof text !== "string" || (action.type === "budget" && !text.trim())) throw new UsageError("Invalid budget or reason");
  await jasperWrite(s, { directory }, caller, {
    name: `intake.${action.type}`, target: `intake:${releaseId}`, releaseId, texts: { text },
    ...(decision ? { decision } : { owner: "discovery_budget" as const }), checkScreening: guard,
  }, async (tx, stamp) => {
    const { actor, facts } = await current(tx);
    if (actor.accountable !== stamp.accountable) throw new UsageError("Authority changed. Reload Intake.");
    const at = nowIso();
    if (action.type === "budget") {
      const b = tx.t.intakeBudget;
      const values = { value: text.trim(), recorded_by: stamp.by, recorded_at: at };
      await tx.q.insert(b).values({ release_id: releaseId, ...values }).onConflictDoUpdate({ target: b.release_id, set: values });
      return;
    }
    const reason = text.trim();
    const result = decideFlow("intake", {
      type: action.type, actor: { kind: "person", roles: ["sponsor"], ...(actor.deputy && { deputy: "project" }) },
      on: at.slice(0, 10), reason,
    }, facts);
    if (!result.ok) throw new UsageError(result.message);
    await tx.q.insert(tx.t.intakeDecision).values({
      release_id: releaseId, revision, outcome: action.type, reason: reason || null, signed_by: stamp.by, signed_at: at,
    });
    if (action.type === "start_discovery") await moveRelease(tx, releaseId, { fromStage: 1, toStage: 2, at });
    if (action.type === "reject") await setReleaseState(tx, releaseId, { from: "active", to: "closed", reason, at });
  });
}
