// A single checkpoint per team, read and changed only under the role hold. Store delivery
// receipts, never brief contents. A timeout is not evidence that T3 refused the launch.
import type { RoleBackend, RoleStartOutcome } from "./commands/role.ts";
import { warn } from "./output.ts";
import { AppError } from "./errors.ts";
import { isProjectHeld } from "./project-status.ts";
import { drainRoleInbox, nightLockedUntil } from "./role-deliver.ts";
import { keepRoleHold, withRoleHold, type RoleHold } from "./role-hold.ts";
import { missStep, roleHost, runPlace, type RoleRun } from "./role-run.ts";
import { PAST_THE_END, t3BaseUrl } from "./t3/client.ts";
import type { T3Seam } from "./t3/dispatch.ts";
import { teamAllowsMachine } from "./team.ts";

export interface Launch {
  machine: string;
  t3_host: string;
  startedAt: string;
  missingSince?: string;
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
  predecessorThread: string;
  endedAt: string;
  attempts: number;
  launch?: Launch;
}

export interface Attempt {
  state: Checkpoint;
  absent(): Promise<void>;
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
  const night = await b.night(new Date(now()));
  if (night.recorded ? night.lock : nightLockedUntil(new Date(now()))) return "night locked";
  const view = await b.team.show(team);
  if (!view?.members.length) return "empty team";
  if (!teamAllowsMachine(view.machines, roleHost(b))) return "other machine";
  const projects = await b.team.projects();
  const members = view.members.map(id => projects.find(p => p.id === id));
  if (members.some(p => !p?.status || !["active", "paused", "archived", "moving"].includes(p.status))) return "eligibility unknown";
  return members.every(isProjectHeld) ? "team paused" : null;
}

// Scan all pages. A missing title alone cannot rule out a rename. During the
// launch window only a known seat or a subagent can safely be discounted.
async function findLaunch(s: T3Seam, launch: Launch, seats: Set<string>, until: number) {
  let cursor = 0;
  let possibleRename = false;
  let match: string | undefined;
  const listed = new Set<string>();
  for (;;) {
    const page = await s.list({ projectId: launch.projectId, cursor, limit: 100, includeSubagents: false });
    if (page.projectId !== launch.projectId) throw new AppError("wrong project");
    for (const t of page.threads) {
      listed.add(t.threadId);
      if (t.title === launch.clientRequestId) {
        if (match && match !== t.threadId) throw new AppError("ambiguous launch");
        match = t.threadId;
      } else if (!seats.has(t.threadId) && !t.parentThreadId) {
        let created = Date.parse(t.createdAt ?? "");
        if (!Number.isFinite(created)) {
          const { thread } = await s.read(t.threadId, { afterPosition: PAST_THE_END, limit: 1 });
          created = Date.parse(thread.createdAt ?? "");
        }
        if (!(created < Date.parse(launch.startedAt) || created > until)) possibleRename = true;
      }
    }
    if (page.nextCursor === null) {
      if ((page.total ?? 0) > listed.size) throw new AppError("incomplete listing");
      break;
    }
    if (page.nextCursor <= cursor) throw new AppError("incomplete listing");
    cursor = page.nextCursor;
  }
  if (!match && possibleRename) throw new AppError("cannot exclude a renamed thread");
  if (!match) return null;
  const { thread } = await s.read(match);
  if (thread.threadId !== match || thread.title !== launch.clientRequestId || thread.projectId !== launch.projectId || !thread.latestRunId) throw new AppError("unverified launch");
  return thread;
}

export async function cancelRecovery(b: RoleBackend, team: string, hold: RoleHold) {
  await keepRoleHold(hold, team, role, "recovery was not cancelled");
  await b.configIo!.set(key(team), "null");
}

async function launchHeld(b: RoleBackend, team: string, seam: () => Promise<T3Seam>, hold: RoleHold,
  state: Checkpoint, report: Handoff, now: () => number, manual = false): Promise<RoleStartOutcome | null> {
  const save = (value: Checkpoint | null) => b.configIo!.set(key(team), JSON.stringify(value));
  const { startRoleRun, finishHandoff, acknowledgeHandoff } = await import("./commands/role.ts");
  const runs = await b.open(team);
  let open = runs.find(r => r.role === role);
  const launch = state.launch;
  if (open && !launch) {
    // Any newer run supersedes unclaimed intent, including a run that has
    // since settled and needs the normal end pass. Never change its marker.
    await cancelRecovery(b, team, hold);
    report.skipReason = "another run owns the role";
    return manual ? startRoleRun(b, team, role, await seam(), hold) : null;
  }
  const skip = await eligible(b, team, now).catch(() => "eligibility unknown");
  if (skip) {
    report.skipReason = skip;
    return null;
  }
  const attempt: Attempt = {
    state,
    absent: async () => { delete state.launch; await save(state); },
    prepare: async receipt => { state.launch = receipt; await save(state); },
  };
  await keepRoleHold(hold, team, role, "handoff stopped");
  let started: RoleStartOutcome;
  if (!open && !launch && state.attempts >= 2 && !manual) {
    report.skipReason = `recovery exhausted, run ob role start ${team} architect`;
    return null;
  }
  let s: T3Seam | undefined;
  if (launch) {
    if (runPlace(launch, roleHost(b), t3BaseUrl()) !== "here") {
      report.skipReason = "launch belongs to another machine";
      return null;
    }
    s = await seam();
    const orphan = open?.id !== launch.runId;
    if (orphan || !open?.thread_id) {
      const since = launch.missingSince ?? new Date(now()).toISOString();
      const seats = new Set([state.predecessorThread, ...runs.flatMap(r => r.thread_id ? [r.thread_id] : [])]);
      const thread = await findLaunch(s, launch, seats, Date.parse(since));
      await keepRoleHold(hold, team, role, "reconciliation stopped");
      if (!thread) {
        if (missStep({ missing_since: launch.missingSince ?? null }, new Date(now())) !== "end") {
          launch.missingSince = since;
          await save(state);
          throw new AppError("unverified launch");
        }
        if (!orphan) await b.update(team, launch.runId, { end_reason: "gone" });
        await attempt.absent();
        open = undefined;
      } else if (orphan || thread.settled || thread.archived) {
        // An older client already ended the marker. Respect that stop and
        // retire only the thread positively identified by the request.
        if (!thread.settled && !thread.archived) await s.settle(thread.threadId);
        await acknowledgeHandoff(b, team, launch);
        if (!orphan) await b.update(team, launch.runId, { end_reason: "gone" });
      } else {
        open = await b.update(team, launch.runId, { thread_id: thread.threadId });
      }
      if (orphan || thread?.settled || thread?.archived) {
        await cancelRecovery(b, team, hold);
        report.skipReason = "successor already ended";
        return null;
      }
    }
  }
  if (open) {
    s ??= await seam();
    started = await finishHandoff(b, s, open, open.thread_id!, attempt);
  } else {
    if (state.attempts >= 2 && !manual) throw new AppError("recovery exhausted");
    state.attempts++;
    delete state.launch;
    report.attemptedAt = new Date(now()).toISOString();
    await save(state);
    s ??= await seam();
    started = await startRoleRun(b, team, role, s, hold, attempt);
  }
  report.readyAt = new Date(now()).toISOString();
  report.successorRunId = started.run.id;
  if (started.pinWarning) report.pinWarning = started.pinWarning;
  if (started.auto_settle_warning) report.autoSettleWarning = "disable auto-settle on successor";
  await keepRoleHold(hold, team, role, "receipt cleanup deferred");
  await save(null);
  await s.rename(started.thread_id, state.launch!.title).catch(() => warn("role: successor keeps its launch title"));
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
  return runAttempt(b, team, { predecessor: ended.id, predecessorThread: ended.thread_id, endedAt, attempts: 0 }, async () => s, hold, now);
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
