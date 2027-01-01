import { and, desc, eq } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { type Answer, discoveryScope, validAnswer } from "./discovery-evidence.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { checklist } from "./popia.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { lockStaff, mayDecide, ownsWrite, resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string; workspace: "live" | "test" };
type Expected = { revision: number; version: number; expected: string };

async function context(s: Store, directory: StaffDirectory, personId: number, target: Target, write: boolean) {
  const { initiative, release, workspace } = target;
  const releaseId = initiative + "/" + release;
  const { q, t } = s;
  const { initiative: i, initiativeRelease: r, releaseIntake: a, discoveryDecision: d } = t;
  await lockStaff(s);
  const [person] = await lockIntakeRows(s, q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personId)));
  if (!person || await smokeSubject(s, personId)) throw new UsageError("Invalid session");
  const [row] = await lockIntakeRows(s, q.select({ project: i, rel: r, request: a }).from(i)
    .innerJoin(r, eq(r.initiative_key, i.key)).innerJoin(a, eq(a.release_id, r.id))
    .where(and(eq(i.key, initiative), eq(r.id, releaseId))));
  if (!row || row.project.smoke_run_id !== null || !["live", "test"].includes(workspace) ||
    await releaseWorkspace(s, initiative, release) !== workspace) throw new UsageError("Invalid discovery release");
  if (s.kind === "postgres") {
    await lockIntakeRows(s, q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, initiative)));
    await lockIntakeRows(s, q.select().from(t.staffRole).where(eq(t.staffRole.email, person.email)));
    await lockIntakeRows(s, q.select().from(t.staffGrant).where(eq(t.staffGrant.grantee, person.email)));
  }
  const actor = await resolveActor(s, directory, { personId }, { releaseId });
  if (!actor || (!ownsWrite(actor, "record_popia") && (write || !mayDecide(actor, "sign_popia_item"))))
    throw new UsageError("Current assignment required");
  const revision = row.request.revision;
  if (write) {
    const { stage, state } = row.rel;
    const decision = t.intakeDecision;
    const [signed] = await q.select().from(decision).where(and(eq(decision.release_id, releaseId), eq(decision.revision, revision)));
    if (state !== "active" || (stage !== 1 && stage !== 2) || (signed && (stage === 1 || signed.outcome !== "start_discovery")))
      throw new UsageError("Active Intake or Discovery required");
    if ((await scopingEdit(s, releaseId)).frozen) throw new UsageError("Release frozen");
    if (await hasOpenHold(s, "intake:" + releaseId)) throw new UsageError("Resolve the Intake hold first");
  }
  const rows = await checklist(s, target, true);
  const history = await q.select().from(d).where(eq(d.release_id, releaseId)).orderBy(desc(d.version));
  const current = await discoveryScope(s, target, revision, rows, true);
  return { history, actor, revision, version: history[0]?.version ?? 0, current };
}

export function discoveryHistory(s: Store, directory: StaffDirectory, { personId }: { personId: number }, target: Target) {
  return s.txn("read discovery history", async tx => {
    const { history, revision, version, current } = await context(tx, directory, personId, target, false);
    return { history, revision, version, expected: current?.expected ?? "" };
  });
}

export async function saveDiscovery(s: Store, directory: StaffDirectory, { personId }: { personId: number },
  input: Target & Expected & { decision: Answer }) {
  const { initiative, release, workspace, revision, version, expected, decision } = structuredClone(input);
  if (!validAnswer(decision) || typeof initiative !== "string" || typeof release !== "string" ||
    !Number.isSafeInteger(personId) || !Number.isSafeInteger(revision) || !Number.isSafeInteger(version) ||
    Object.keys(input).some(k => !["initiative", "release", "workspace", "revision", "version", "expected", "decision"].includes(k)))
    throw new UsageError("Invalid discovery decision");
  const releaseId = initiative + "/" + release;
  async function check(tx: Store) {
    const c = await context(tx, directory, personId, { initiative, release, workspace }, true);
    if (revision !== c.revision || version !== c.version || !c.current || expected !== c.current.expected)
      throw new UsageError("Stale or invalid discovery evidence");
    return { actor: c.actor, current: c.current };
  }
  await jasperWrite(s, { directory }, { personId }, {
    name: "discovery.record", target: "intake:" + releaseId, releaseId, owner: "record_popia", texts: decision,
    checkScreening: async tx => { await check(tx); },
  }, async (tx, stamp) => {
    const { actor, current } = await check(tx);
    if (actor.accountable !== stamp.accountable) throw new UsageError("Authority changed");
    const revisions = decision.answer === "yes"
      ? Object.fromEntries(decision.selected.map(id => [id, current.revisions[id]])) : null;
    await tx.q.insert(tx.t.discoveryDecision).values({
      release_id: releaseId, person_id: personId, recorded_at: nowIso(), version: version + 1, request_revision: revision,
      scope: JSON.stringify({ format: 1, fingerprint: current.fingerprint, scope: decision.scope, revisions }),
      answer: decision.answer,
      ...(decision.answer === "yes" ? { information: decision.information, purpose: decision.purpose,
        selected_ids: JSON.stringify(decision.selected) } : { reason: decision.reason }),
    });
  });
}
