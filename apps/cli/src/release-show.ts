import { and, eq, ne } from "drizzle-orm";
import { intakeChecks, signatureCheck, staffingChecks, type Check } from "../../../platform/state-machine/src/release-checks.ts";
import { FLOW_ACTORS, RELEASE_FLOW_EDGES, type FlowState, type FlowMove } from "../../../platform/state-machine/src/release-flow.ts";
import { baselineSnapshot } from "./baseline.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { latestSteering } from "./steering.ts";
import { jasperFacts, NOT_RECORDED } from "./release-facts.ts";
import { intakeEvidence } from "./release-intake.ts";
import { RELEASE_STAGES } from "./releases.ts";
import { scopedGateView } from "./scoped-gate.ts";
import { loadScoping } from "./scoping-facts.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { releaseRoles, soloPerson } from "./staff.ts";

type Result = Pick<Check, "id" | "label"> & { status: "pass" | "open" | "not evaluated"; reason?: string };
function result({ id, label, pass }: Check, reason?: string): Result {
  return reason ? { id, label, status: "not evaluated", reason } : { id, label, status: pass ? "pass" : "open" };
}

const labels: Record<FlowMove["type"], string> = {
  start_discovery: "Start discovery", send_back: "Send back", reject: "Reject", cancel: "Cancel",
  accept_provider: "Accept provider project only", agree_baseline: "Agree baseline", freeze: "Freeze",
  plan_signed: "Sign frozen package and pack", refuse_plan: "Refuse plan",
  start: "Record start", wait: "Record wait", ceo: "Refer to CEO", review_due: "Review due",
  keep_waiting: "Keep waiting", steering_close: "Close release", ceo_start: "CEO start", ceo_wait: "CEO wait",
  dispute_missed: "Record missed deadline", confirm_staffing: "Confirm staffing", slip: "Report slip",
  tickets_created: "Move to Build after ticket creation",
};
const available = new Set(["start_discovery", "send_back", "reject", "agree_baseline", "refuse_plan", "start", "wait", "ceo"]);
const unavailable = "no screen or command yet";

async function nextActions(s: Store, id: string, stage: number, sponsor: boolean) {
  const stages: Record<number, FlowState> = { 1: "intake", 2: "current_process", 3: "scoping", 4: "scoped_gate" };
  const from = stage === 5 ? (await latestSteering(s, id)).subState as FlowState : stages[stage];
  if (!from) return [];
  const events = Object.keys(RELEASE_FLOW_EDGES[from]) as FlowMove["type"][];
  const actions = events.map(event => ({
    label: labels[event], roles: event === "start_discovery" && !sponsor ? ["pm"] : FLOW_ACTORS[event],
    ...(available.has(event) ? {} : { availability: unavailable }),
  }));
  if (stage === 3) actions.push({ label: "Reconfirm evidence", roles: ["evidence owner"], availability: unavailable });
  return actions;
}

async function scoping(s: Store, initiative: string, release: string, pm?: string) {
  const p = s.t.signinPerson;
  const people = pm ? await s.q.select({ id: p.id }).from(p).where(eq(p.email, pm)).limit(2) : [];
  const person = people.length === 1 ? people[0] : undefined;
  const directory = staffDirectoryFor(s);
  const employment = person && pm ? await directory.employment(pm) : undefined;
  const reason = !pm ? "No project PM" : people.length > 1 ? "Multiple PM sign-in records" : !person ? "PM has no sign-in record" :
    employment === "unknown" ? "Directory returned unknown for PM" :
    employment !== "active" ? "PM is not active" : undefined;
  const unknown = new Set<string>();
  const view = await loadScoping(s, initiative, release, reason ? undefined : person?.id, check => ({
    async employment(email) {
      const status = email === pm && employment ? employment : await directory.employment(email);
      if (status === "unknown") unknown.add(check);
      return status;
    },
  }));
  if (!view) throw new AppError("Release not found");
  return view.checks.map(c => result(c, unknown.has(c.id) ? "Directory returned unknown" :
    ["check-9", "check-10", "overlap", "cost"].includes(c.id) ? reason : undefined));
}

export async function resolveReleaseId(s: Store, id: string) {
  const r = s.t.initiativeRelease;
  if (!id.includes("/")) {
    const candidates = await s.q.select({ id: r.id }).from(r)
      .where(and(eq(r.initiative_key, id), ne(r.state, "closed"))).orderBy(r.seq);
    if (!candidates.length) throw new AppError("No non-closed release for " + id);
    if (candidates.length > 1) throw new AppError("Choose a release: " + candidates.map(c => c.id).join(", "));
    id = candidates[0]!.id;
  }
  return id;
}

export async function showRelease(s: Store, id: string) {
  const { initiativeRelease: r, initiative: i, releaseIntake: intake, intakeDecision: decision, signinPerson: p } = s.t;
  id = await resolveReleaseId(s, id);
  const [row] = await s.q.select({ initiative: i.key, workspace: i.workspace, smoke: i.smoke_run_id,
    stage: r.stage, state: r.state, seq: r.seq, requester: intake.requested_by, outcome: decision.outcome })
    .from(r).innerJoin(i, eq(i.key, r.initiative_key)).leftJoin(intake, eq(intake.release_id, r.id))
    .leftJoin(decision, and(eq(decision.release_id, r.id), eq(decision.revision, intake.revision))).where(eq(r.id, id));
  if (!row) throw new AppError("Unknown release " + id);
  const { initiative, workspace, stage, state, requester } = row;
  const release = "R" + row.seq;
  const [person] = requester?.startsWith("person:") ?
    await s.q.select({ email: p.email }).from(p).where(eq(p.id, Number(requester.slice(7)))) : [];
  const roles = await releaseRoles(s, initiative, person?.email ?? requester);
  let checks: Result[] = [];
  const notes: string[] = [];
  if (await soloPerson(s, initiative)) notes.push("Solo mode is on");
  const empty = () => jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
  let actions = state === "active" ? await nextActions(s, id, stage, !!roles.sponsor.length) : [];
  if (stage === 1) {
    const review = await intakeEvidence(s, initiative, release, !!requester, row.smoke === null);
    if (state === "active" && row.outcome === "send_back") actions = [{ label: "Correct the request", roles: ["requester"] }];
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
      checks = gate.checks.map(({ id, label, state }) => state === "not_recorded"
        ? { id, label, status: "not evaluated", reason: NOT_RECORDED }
        : { id, label, status: state === "pass" ? "pass" : "open" });
    }
    checks.push(...signatureCheck({ ...empty(), ...(gate.snapshot && { snapshot: gate.snapshot.id }) }).map(c => result(c)));
  } else if (stage === 5) {
    notes.push("Staffing and the transition to Build have no screen or command yet");
    checks = staffingChecks(empty()).map(c => result(c, "Staffing facts are not gathered in the product yet"));
  }
  return { id, stage, stageName: RELEASE_STAGES[stage], state, checks, roles, actions, notes };
}
