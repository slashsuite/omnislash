// A single checkpoint per team, read and changed only under the role hold. Store delivery
// receipts, never brief contents. A timeout is not evidence that T3 refused the launch.
import type { RoleBackend, RoleStartOutcome } from "./commands/role.ts";
import { AppError } from "./errors.ts";
import { isProjectHeld } from "./project-status.ts";
import { drainRoleInbox, nightLockedUntil } from "./role-deliver.ts";
import { keepRoleHold, withRoleHold, type RoleHold } from "./role-hold.ts";
import { roleHost, runPlace, type RoleRun } from "./role-run.ts";
import { t3BaseUrl } from "./t3/client.ts";
import type { T3Seam } from "./t3/dispatch.ts";
import { teamAllowsMachine } from "./team.ts";

interface Launch {
  runId: number;
  projectId: string;
  clientRequestId: string;
  title: string;
  noteRun: number | null;
  inboxIds: number[];
  steps: number[];
}

interface Checkpoint {
  predecessor: number;
  endedAt: string;
  attempts: number;
  launch?: Launch;
}

export interface Attempt {
  state: Checkpoint;
  prepare(launch: Launch): Promise<void>;
}

export interface Handoff {
  endedAt: string;
  attemptedAt?: string;
  readyAt?: string;
  successorRunId?: number;
  skipReason?: string;
  failure?: string;
  pinWarning?: string | undefined;
  autoSettleWarning?: string;
}

export function renderHandoff(h: Handoff): string {
  return "context handoff " + Object.entries(h).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(" ");
}

const role = "architect";
const key = (team: string) => `role_handoff_${team}`;

export async function pendingHandoff(b: RoleBackend, team: string): Promise<Checkpoint | null> {
  const raw = await b.configIo?.get(key(team));
  return raw ? JSON.parse(raw) : null;
}

async function eligible(b: RoleBackend, team: string, now: () => number): Promise<string | null> {
  if (!b.night || !b.configIo || !b.inbox) return "eligibility unknown";
  const night = await b.night();
  if (night.recorded ? night.lock : nightLockedUntil(new Date(now()))) return "night locked";
  const view = await b.team.show(team);
  if (!view?.members.length) return "empty team";
  if (!teamAllowsMachine(view.machines, roleHost(b))) return "other machine";
  const projects = await b.team.projects();
  const members = view.members.map(id => projects.find(p => p.id === id));
  if (members.some(p => !p?.status || !["active", "paused", "archived", "moving"].includes(p.status))) return "eligibility unknown";
  return members.every(isProjectHeld) ? "team paused" : null;
}

async function launchHeld(b: RoleBackend, team: string, seam: () => Promise<T3Seam>, hold: RoleHold,
  state: Checkpoint, report: Handoff, now: () => number, manual = false): Promise<RoleStartOutcome | null> {
  const skip = await eligible(b, team, now).catch(() => "eligibility unknown");
  if (skip) {
    report.skipReason = skip;
    return null;
  }
  const save = (value: Checkpoint | null) => b.configIo!.set(key(team), JSON.stringify(value));
  const { startRoleRun, finishHandoff } = await import("./commands/role.ts");
  const [open] = await b.open(team, role);
  const attempt: Attempt = { state, prepare: async launch => {
    state.launch = launch;
    await save(state);
  } };
  await keepRoleHold(hold, team, role, "handoff stopped");
  let started: RoleStartOutcome;
  let s: T3Seam;
  if (open) {
    const launch = state.launch;
    if (!launch || launch.runId !== open.id || runPlace(open, roleHost(b), t3BaseUrl()) !== "here") {
      report.skipReason = "another run owns the role";
      return null;
    }
    s = await seam();
    let run = open;
    if (!open.thread_id) {
      // T3 does not expose a request lookup. Until recorded, the unique request ID
      // is also the title. A missing or ambiguous list result never frees the marker.
      const page = await s.list({ projectId: launch.projectId, titleContains: launch.clientRequestId });
      const hits = page.threads.filter(t => t.title === launch.clientRequestId && !t.settled);
      if (hits.length !== 1 || page.nextCursor !== null) throw new AppError("unverified launch");
      const { thread } = await s.read(hits[0]!.threadId);
      if (thread.title !== launch.clientRequestId || thread.projectId !== launch.projectId || thread.settled || thread.archived || !thread.latestRunId) throw new AppError("unverified thread");
      await keepRoleHold(hold, team, role, "reconciliation stopped");
      run = await b.update(team, open.id, { thread_id: thread.threadId });
    }
    started = await finishHandoff(b, s, run, run.thread_id!, attempt);
  } else {
    if (state.attempts >= 2 && !manual) throw new AppError("recovery exhausted");
    state.attempts++;
    delete state.launch;
    report.attemptedAt = new Date(now()).toISOString();
    await save(state);
    s = await seam();
    started = await startRoleRun(b, team, role, s, hold, attempt);
  }
  report.readyAt = new Date(now()).toISOString();
  report.successorRunId = started.run.id;
  if (started.pinWarning) report.pinWarning = started.pinWarning;
  if (started.auto_settle_warning) report.autoSettleWarning = "disable auto-settle on successor";
  await keepRoleHold(hold, team, role, "receipt cleanup deferred");
  await save(null);
  await drainRoleInbox(b.inbox!, team, role, hold, s, started);
  return started;
}

async function runAttempt(b: RoleBackend, team: string, state: Checkpoint, seam: () => Promise<T3Seam>, hold: RoleHold, now: () => number): Promise<Handoff> {
  const report: Handoff = { endedAt: state.endedAt };
  try {
    await launchHeld(b, team, seam, hold, state, report, now);
  } catch {
    const [open] = await b.open(team, role).catch(() => []);
    report.failure = report.readyAt ? "inbox drain failed, retry delivery" :
      open ? `verify run ${open.id} with role tick before retrying` :
      state.attempts >= 2 ? `recovery exhausted, run ob role start ${team} architect` : "launch failed, next eligible tick retries once";
  }
  return report;
}

export async function handoff(b: RoleBackend, team: string, ended: RoleRun, s: T3Seam | null, hold: RoleHold, locked: boolean, now: () => number): Promise<Handoff> {
  const endedAt = ended.ended_at!;
  if (!s || !ended.thread_id || locked) return { endedAt, skipReason: locked ? "night locked" : "threadless predecessor" };
  return runAttempt(b, team, { predecessor: ended.id, endedAt, attempts: 0 }, async () => s, hold, now);
}

export async function recoverHandoff(b: RoleBackend, team: string, seam: () => Promise<T3Seam>, now = Date.now) {
  if (!await pendingHandoff(b, team)) return null;
  const got = await withRoleHold(b, team, role, { waitMs: 0 }, async hold => {
    const state = await pendingHandoff(b, team);
    if (!state) return null;
    return { id: state.predecessor, handoff: await runAttempt(b, team, state, seam, hold, now) };
  });
  return got.taken ? got.value : null;
}

export async function handoffManual(b: RoleBackend, team: string, s: T3Seam, hold: RoleHold) {
  const state = await pendingHandoff(b, team);
  const report: Handoff = { endedAt: state!.endedAt };
  const started = await launchHeld(b, team, async () => s, hold, state!, report, Date.now, true);
  if (!started) throw new AppError(report.skipReason!);
  return started;
}
