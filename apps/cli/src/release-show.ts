import { eq } from "drizzle-orm";
import { intakeChecks, signatureCheck, staffingChecks, type Check } from "../../../platform/state-machine/src/release-checks.ts";
import { FLOW_ACTORS, type FlowMove } from "../../../platform/state-machine/src/release-flow.ts";
import { baselineSnapshot } from "./baseline.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { jasperFacts } from "./release-facts.ts";
import { intakeEvidence } from "./release-intake.ts";
import { RELEASE_STAGES } from "./releases.ts";
import { scopedGateView } from "./scoped-gate.ts";
import { loadScoping } from "./scoping-facts.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { releaseRoles, resolveActor } from "./staff.ts";

type Result = Pick<Check, "id" | "label"> & { status: "pass" | "open" | "not evaluated"; reason?: string };
function result({ id, label, pass }: Check, reason?: string): Result {
  return reason ? { id, label, status: "not evaluated", reason } : { id, label, status: pass ? "pass" : "open" };
}

function nextActions(stage: number, sponsor: boolean) {
  const unavailable = "no screen or command yet";
  const action = (event: FlowMove["type"], label: string, availability?: string) => ({
    label, roles: event === "start_discovery" && !sponsor ? ["pm"] : FLOW_ACTORS[event],
    ...(availability && { availability }),
  });
  switch (stage) {
    case 1: return [action("start_discovery", "Start discovery"), action("send_back", "Send back"),
      action("reject", "Reject"), action("accept_provider", "Accept provider project only", unavailable)];
    case 2: return [action("agree_baseline", "Agree baseline")];
    case 3: return [action("freeze", "Freeze", unavailable),
      { label: "Reconfirm evidence", roles: ["evidence owner"], availability: unavailable }];
    case 4: return [action("plan_signed", "Sign frozen package and pack", unavailable), action("refuse_plan", "Refuse plan")];
    case 5: return [action("start", "Record start", unavailable), action("wait", "Record wait", unavailable),
      action("ceo", "Refer to CEO", unavailable), action("confirm_staffing", "Confirm staffing", unavailable),
      action("tickets_created", "Move to Build after ticket creation", unavailable)];
    default: return [];
  }
}

async function scoping(s: Store, initiative: string, release: string, pm?: string) {
  const p = s.t.signinPerson;
  const [person] = pm ? await s.q.select({ id: p.id }).from(p).where(eq(p.email, pm)).limit(1) : [];
  const directory = staffDirectoryFor(s);
  const employment = pm && await directory.employment(pm);
  const actor = person && employment === "active" &&
    await resolveActor(s, directory, { personId: person.id }, { releaseId: initiative + "/" + release });
  const reason = !pm ? "No project PM" : !person ? "PM has no sign-in record" :
    employment === "unknown" ? "Directory returned unknown for PM" :
    !actor || !actor.roles.includes("pm") ? "PM is not active" : undefined;
  const view = await loadScoping(s, initiative, release, reason ? undefined : person?.id);
  if (!view) throw new AppError("Release not found");
  return view.checks.map(c => result(c, ["check-9", "check-10", "overlap", "cost"].includes(c.id) ? reason : undefined));
}

export async function showRelease(s: Store, id: string) {
  const { initiativeRelease: r, initiative: i, releaseIntake: intake, signinPerson: p } = s.t;
  const [row] = await s.q.select({ initiative: i.key, workspace: i.workspace, smoke: i.smoke_run_id,
    stage: r.stage, state: r.state, seq: r.seq, requester: intake.requested_by })
    .from(r).innerJoin(i, eq(i.key, r.initiative_key)).leftJoin(intake, eq(intake.release_id, r.id)).where(eq(r.id, id));
  if (!row) throw new AppError("Unknown release " + id);
  const { initiative, workspace, stage, state, requester } = row;
  const release = "R" + row.seq;
  const [person] = requester?.startsWith("person:") ?
    await s.q.select({ email: p.email }).from(p).where(eq(p.id, Number(requester.slice(7)))) : [];
  const roles = await releaseRoles(s, initiative, person?.email ?? requester);
  let checks: Result[] = [];
  const notes: string[] = [];
  const empty = () => jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
  if (stage === 1) {
    const review = await intakeEvidence(s, initiative, release, !!requester, row.smoke === null);
    checks = intakeChecks(review.facts).map(c => result(c));
  } else if (stage === 2) {
    const baseline = await baselineSnapshot(s, { initiative, release, workspace });
    checks = baseline.checks.map(c => result(c));
    notes.push(baseline.view.next);
  } else if (stage === 3) {
    checks = await scoping(s, initiative, release, roles.pm[0]);
  } else if (stage === 4) {
    const gate = await scopedGateView(s, id);
    if (!gate.snapshot) notes.push("No frozen snapshot");
    else {
      notes.push("Frozen snapshot " + gate.snapshot.id);
      checks = gate.checks.map(({ id, label, state }) => ({ id, label, status: state === "pass" ? "pass" : "open" }));
    }
    checks.push(...signatureCheck({ ...empty(), ...(gate.snapshot && { snapshot: gate.snapshot.id }) }).map(c => result(c)));
  } else if (stage === 5) {
    checks = staffingChecks(empty()).map(c => result(c, "Staffing facts are not gathered in the product yet"));
  }
  const actions = state === "active" ? nextActions(stage, !!roles.sponsor.length) : [];
  if (state === "active" && stage <= 5) actions.push({ label: "Cancel", roles: FLOW_ACTORS.cancel, availability: "no screen or command yet" });
  return { id, stage, stageName: RELEASE_STAGES[stage], state, checks, roles, actions, notes };
}
