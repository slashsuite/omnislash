// A single checkpoint per team, read and changed only under the role hold. Store delivery
// receipts, never brief contents. A timeout is not evidence that T3 refused the launch.
import type { RoleBackend, RoleStartOutcome } from "./commands/role.ts";
import { warn } from "./output.ts";
import { AppError } from "./errors.ts";
import { isProjectHeld } from "./project-status.ts";
import { drainRoleInbox, nightLockedUntil } from "./role-deliver.ts";
import { keepRoleHold, withRoleHold, type RoleHold } from "./role-hold.ts";
import { missStep, roleHost, runPlace } from "./role-run.ts";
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
  launch?: Launch;
}

export interface Handoff {
  endedAt: string;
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

export async function pendingHandoff(b: RoleBackend, team: string, hold?: RoleHold): Promise<Checkpoint | null> {
  const raw = await b.configIo?.get(key(team));
  const state: Checkpoint | null = raw ? JSON.parse(raw) : null;
  // Older clients left retry intent even when T3 refused. Only a launch receipt
  // can represent a real thread. Discard bare intent under the delivery hold.
  if (hold && state && !state.launch) {
    await cancelRecovery(b, team, hold);
    return null;
  }
  return state;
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

async function reconcileHeld(b: RoleBackend, team: string, seam: () => Promise<T3Seam>, hold: RoleHold,
  state: Checkpoint, report: Handoff, now: () => number): Promise<RoleStartOutcome | null> {
  const save = (value: Checkpoint | null) => b.configIo!.set(key(team), JSON.stringify(value));
  const { finishHandoff, acknowledgeHandoff } = await import("./commands/role.ts");
  const runs = await b.open(team);
  let open = runs.find(r => r.role === role);
  const launch = state.launch;
  if (!launch) {
    await cancelRecovery(b, team, hold);
    report.skipReason = "obsolete retry cleared";
    return null;
  }
  const skip = await eligible(b, team, now).catch(() => "eligibility unknown");
  if (skip) {
    report.skipReason = skip;
    return null;
  }
  await keepRoleHold(hold, team, role, "handoff stopped");
  if (runPlace(launch, roleHost(b), t3BaseUrl()) !== "here") {
    report.skipReason = "launch belongs to another machine";
    return null;
  }
  const s = await seam();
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
      await cancelRecovery(b, team, hold);
      report.skipReason = "launch absent";
      return null;
    } else if (orphan || thread.settled || thread.archived) {
      // An older client already ended the marker. Respect that stop and
      // retire only the thread positively identified by the request.
      if (!thread.settled && !thread.archived) await s.settle(thread.threadId);
      await acknowledgeHandoff(b, team, launch);
      if (!orphan) await b.update(team, launch.runId, { end_reason: "gone" });
    } else {
      open = await b.update(team, launch.runId, { thread_id: thread.threadId });
    }
    if (orphan || thread.settled || thread.archived) {
      await cancelRecovery(b, team, hold);
      report.skipReason = "successor already ended";
      return null;
    }
  }
  if (!open?.thread_id) throw new AppError("unverified launch");
  const started = await finishHandoff(b, s, open, open.thread_id, launch);
  report.readyAt = new Date(now()).toISOString();
  report.successorRunId = started.run.id;
  if (started.pinWarning) report.pinWarning = started.pinWarning;
  if (started.auto_settle_warning) report.autoSettleWarning = "disable auto-settle on successor";
  await keepRoleHold(hold, team, role, "receipt cleanup deferred");
  await save(null);
  await s.rename(started.thread_id, launch.title).catch(() => warn("role: successor keeps its launch title"));
  await drainRoleInbox(b.inbox!, team, role, hold, s, started);
  return started;
}

async function runAttempt(b: RoleBackend, team: string, state: Checkpoint, seam: () => Promise<T3Seam>, hold: RoleHold, now: () => number): Promise<Handoff> {
  const report: Handoff = { endedAt: state.endedAt };
  try {
    await reconcileHeld(b, team, seam, hold, state, report, now);
  } catch {
    const [open] = await b.open(team, role).catch(() => []);
    report.failure = report.readyAt ? "inbox drain failed, retry delivery" :
      open ? `verify run ${open.id} with role tick before retrying` :
      "verify the pending launch with role tick";
  }
  return report;
}

export async function reconcileHandoff(b: RoleBackend, team: string, seam: () => Promise<T3Seam>, now = Date.now) {
  if (!await pendingHandoff(b, team)) return null;
  const got = await withRoleHold(b, team, role, { waitMs: 0 }, async hold => {
    const state = await pendingHandoff(b, team);
    if (!state) return null;
    return { id: state.predecessor, handoff: await runAttempt(b, team, state, seam, hold, now) };
  });
  return got.taken ? got.value : null;
}
