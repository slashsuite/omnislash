// `ob role start|status|end`: one run per team role (see ../role-run.ts for the record and its guards).
//
// One procedure serves the store and the API client: each passes a `RoleBackend` for the data, and the T3 half (read
// the thread, launch, pin, settle) runs here, where T3 is. A run records the machine and the T3 it was opened on
// (`machine`, `t3_host`). Every T3 is on loopback, so the machine is what tells them apart: another machine never
// reads that run's thread, so it never judges it gone.
import type { Ctx, Flags } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { print, warn, type Mode } from "../output.ts";
import {
  checkRoleNote,
  markRoleNoteShown,
  markRoleRun,
  found,
  MissingThreadError,
  missStep,
  runPlace,
  openRoleRuns,
  parseEndReason,
  roleNoteLines,
  roleRunHolder,
  roleRunLeaseKey,
  updateRoleRun,
  writeRoleNote,
  type RoleRun,
  type RoleRunEndReason,
  type RoleRunPatch,
  roleHost,
} from "../role-run.ts";
import { keepRoleHold, requireRoleHold, type RoleHold, type RoleHoldBackend, type RoleHoldWait } from "../role-hold.ts";
import { ROLE_GUIDANCE } from "../role-guidance.ts";
import { gatherRoleBrief, readPacing, renderRoleBrief, roleBriefStoreFacts, type BriefRow, type RoleBriefFacts, type RoleBriefStoreFacts } from "../role-brief.ts";
import { bodyFromFlags } from "./doc.ts";
import type { Database } from "bun:sqlite";
import { asStore, type Store } from "../db/store.ts";
import { acceptArchitectIdle, architectActivity, isArchitectRevision, MAX_ARCHITECT_REVISION } from "../architect-activity.ts";
import type { RoleActivityResponse, RoleIdleResponse } from "../api/contract.ts";
import { markRoleMessagesRead } from "../inbox.ts";
import { pacingSource, t3Cache } from "./usage.ts";
import { resolveRoute } from "../model-routes.ts";
import { loadRouteInputs, storeConfigIo } from "../model-routes-io.ts";
import type { ConfigIO } from "../review-readers.ts";
import { existsSync } from "node:fs";
import { acquireLease, heartbeatLease, LeaseExpiredError, releaseLease } from "../../../../platform/cli-coord/src/lease.ts";
import { rowVerdictState } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import { parseTeamRole, teamMachineRefusal, teamRoleAgentId, teamThreadTitle, type TeamRole, type TeamView } from "../team.ts";
import { t3BaseUrl, T3Error } from "../t3/client.ts";
import {
  readTeamThread,
  readThreadHeader,
  resolveModelAndEffort,
  t3ProjectFor,
  t3Seam,
  teamAutoSettleOff,
  T3_AGENT_TTL_S,
  T3_DEFAULT_RUNTIME_MODE,
  T3_LAUNCHER,
  type AgentRegistry,
  type T3Seam,
} from "../t3/dispatch.ts";
import { refuseUnreadFlags } from "./capture.ts";
import type { TeamBackend } from "./t3-team.ts";
import { storeTeamBackend } from "./t3.ts";
import { runRoleTick, type TickBackend } from "./role-tick.ts";
import { homeTeamOf } from "../dev-folders.ts";
import { memberCheckoutOf } from "../team-home.ts";
import { storeInboxBackend } from "./inbox.ts";
import { reconcileDependencyReleases } from "../pending-dependency-release.ts";
import { recordStaleBuilder, tickFindings } from "../role-tick.ts";
import { parseJsonMap, storeConflictSource } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import { settingFor } from "../settings.ts";
import { finishScheduledJobRun, tickScheduledJobs } from "../scheduled-jobs.ts";
import { groupRole } from "../t3/thread-group.ts";
import { cancelRecovery, type Launch, pendingHandoff } from "../role-handoff.ts";
import { readNightLock } from "../night.ts";
import {
  addRoleStep,
  checkStepBody,
  closeRoleStep,
  markRoleStepSent,
  openRoleSteps,
  parseStepId,
  stepLine,
  type NewRoleStep,
  type RoleStep,
  type RoleStepCloseReason,
} from "../role-step.ts";

/** A role's planned next steps, in the store or over the API. Each call refuses an unknown team. */
interface RoleStepBackend {
  add(team: string, role: TeamRole, step: NewRoleStep): Promise<RoleStep>;
  /** The open steps, oldest first; one role's when `role` is named. */
  open(team: string, role?: TeamRole): Promise<RoleStep[]>;
  /** Close an open step of (team, role); another role's or team's step, or a closed one, is refused. */
  close(team: string, role: TeamRole, id: number, reason: RoleStepCloseReason, note?: string | null): Promise<RoleStep>;
  /** Record that the tick sent the step to run `runId`. */
  sent(team: string, role: TeamRole, id: number, runId: number): Promise<RoleStep>;
}

/** Where the runs live: the store on this machine, or the API. The T3 half is the caller's. */
export interface RoleBackend {
  night?: (now: Date) => Promise<import("../night.ts").NightRead>;
  inbox?: Pick<import("./inbox.ts").InboxBackend, "list" | "read">;
  team: Pick<TeamBackend, "projects" | "show" | "registry" | "cwdRepo" | "homeOf" | "checkouts" | "dropRow">;
  /** The team's open runs, one role's when `role` is named. An unknown team throws. */
  open(team: string, role?: TeamRole): Promise<RoleRun[]>;
  /** Insert the role's marker and take its lease, or answer the open run (`created` false). */
  mark(team: string, role: TeamRole, t3Host: string, machine: string): Promise<{ run: RoleRun; created: boolean }>;
  update(team: string, id: number, patch: RoleRunPatch): Promise<RoleRun>;
  /** OS-55: the store half of a brief (a read: the note stays waiting). */
  briefFacts(team: string, role: TeamRole): Promise<RoleBriefStoreFacts>;
  /** OS-55: mark a run's note shown, once a brief or a start delivered it. */
  noteShown(team: string, runId: number): Promise<void>;
  /** OS-55: store the successor note on the role's open run, else its last ended one. */
  note(team: string, role: TeamRole, body: string): Promise<RoleRun>;
  /** OS-56: mark inbox messages read by a run, once its start brief listed them. */
  readMessages(team: string, role: TeamRole, ids: number[], by: string): Promise<unknown>;
  /** The role's planned next steps (`ob role next`). */
  steps: RoleStepBackend;
  activity(team: string): Promise<RoleActivityResponse>;
  idle(team: string, observedRevision: number): Promise<RoleIdleResponse>;
  /** The hold a delivery, a start and an end of one role's run take in turn (role-hold.ts). */
  hold: RoleHoldBackend;
  /** OS-145: the config `model_routes` is read from (absent: this machine's models file and the defaults only). */
  configIo?: ConfigIO;
  /** This machine's name, matched against the team's machines (absent: `os.hostname()`). */
  host?: () => string;
}


/** Refuse a run on a machine the team does not run on. */
function requireTeamMachine(backend: RoleBackend, team: TeamView): void {
  const refusal = teamMachineRefusal(team, roleHost(backend));
  if (refusal) throw new AppError(refusal);
}

export interface RoleRunCtx {
  mode: Mode;
  flags: Flags;
  /** The arguments after `role`: `["start", "acme", "architect"]`. */
  args: string[];
  exit?: number | undefined;
}

const ROLE_SUBCOMMANDS = "start|status|end|brief|note|next|activity|idle|tick";

/**
 * The model a role run opens on (OS-145): route `role.<role>` of the active models profile, whose default is the
 * profile's builder range covering 8 when one names it, else Claude Opus (`claudeAgent:claude-opus-5-5`), at the model's
 * default effort (no options sent). The provider is always named, so a run never depends on the T3 project's own
 * default model (a project may have none).
 */
const ROLE_RUN_COMPLEXITY = 8;

async function roleRunModel(backend: RoleBackend, role: TeamRole): Promise<string> {
  return resolveRoute(await loadRouteInputs(backend.configIo ?? null), `role.${role}`).chain[0]!;
}

/** Keep the skill and complete brief together before any launch-only guidance. */
function roleRunSeedMessage(role: TeamRole, brief: string): string {
  const seed = `/ob-${role}\n\n${brief}`;
  return role === "architect" || role === "sentinel" ? `${seed}\n\n${ROLE_GUIDANCE}` : seed;
}

/** The brief's seams on this machine: pacing from the local T3 cache, gate facts from the local worktrees. */
function briefSeams(backend: RoleBackend) {
  return {
    storeFacts: (team: string, role: TeamRole) => backend.briefFacts(team, role),
    pacing: (now: Date) => {
      const source = pacingSource();
      return readPacing(t3Cache(process.env, source), now, source);
    },
    gateFacts: (row: BriefRow) => (existsSync(row.worktree) ? { missing: false, state: rowVerdictState(row) } : { missing: true, state: null }),
  };
}

/**
 * The brief a new run is seeded with (its note is marked shown once the launch went through). A brief that cannot be built never blocks the start: the seed says so and names the command.
 */
async function seedBrief(backend: RoleBackend, team: string, role: TeamRole): Promise<{ text: string; noteRun: number | null; inboxIds: number[] }> {
  try {
    const facts = await gatherRoleBrief(briefSeams(backend), team, role, new Date());
    const fullInbox = role === "architect";
    if (fullInbox) {
      let remaining = 4096;
      facts.inbox = facts.inbox.slice(0, 10).filter(m => (remaining -= m.body.length) >= 0);
    }
    return { text: renderRoleBrief(facts, fullInbox), noteRun: facts.note?.run_id ?? null, inboxIds: facts.inbox.map((m) => m.id) };
  } catch (err) {
    const reason = (err as Error).message;
    warn(`role: the start brief could not be built (${reason})`);
    return { text: `The start brief could not be built (${reason}); run \`ob role brief ${team} ${role}\`.`, noteRun: null, inboxIds: [] };
  }
}

/** The refusal for a run another machine holds. Pure. */
function otherHostRefusal(run: Pick<RoleRun, "id" | "t3_host" | "machine">, host: string, local: string): string {
  return `run ${run.id} was opened on ${run.machine ?? "a machine not recorded"} (T3 ${run.t3_host}); this machine is ${host} (T3 ${local})`;
}

/** The refusal for a run with no machine recorded whose thread this machine's T3 does not know. Pure. */
function unknownMachineRefusal(run: Pick<RoleRun, "id" | "thread_id" | "team" | "role">, host: string, local: string): string {
  return (
    `run ${run.id} has no machine recorded and the T3 of this machine (${host}, T3 ${local}) does not know its thread ${run.thread_id}, so it is taken to be open on another machine; ` +
    `run this there, or end it with \`ob role end ${run.team} ${run.role}\` if its thread is gone`
  );
}

/** Take an ended run's thread off the pinned list; a refusal only warns. */
async function unpinEnded(seam: T3Seam, threadId: string): Promise<void> {
  await seam.unpin(threadId).catch((err: unknown) => warn(`role: thread ${threadId} stays pinned: ${(err as Error).message}`));
}

function flagsFor(sub: string): string[] {
  if (sub === "end") return ["reason"];
  if (sub === "brief") return ["peek"];
  if (sub === "note") return ["body", "body-file"];
  if (sub === "next") return ["ticket", "note"];
  if (sub === "tick") return ["team"];
  return [];
}

async function requireTeam(backend: RoleBackend, name: string): Promise<TeamView> {
  const t = await backend.team.show(name);
  if (!t) throw new AppError(`no team '${name}' (see \`ob t3 team list\`, or add it with \`ob t3 team add ${name}\`)`);
  return t;
}

/** Point the role's agent row at the run's thread, so handoffs and notes reach the live run. */
async function pointSeat(registry: AgentRegistry, team: string, role: TeamRole, threadId: string, repoPath: () => Promise<string>): Promise<void> {
  const id = teamRoleAgentId(team, role);
  const row = await registry.read(id);
  if (row?.launcher === T3_LAUNCHER && row.session_id === threadId) return;
  await registry.register({ id, worktree: await repoPath(), status: "planning", launcher: T3_LAUNCHER, sessionId: threadId, ttlS: T3_AGENT_TTL_S });
}

/**
 * The checkout a team's run belongs to: the team's home when T3 has a project for it, else the cwd's checkout, else (the
 * cwd is in a team home, this team's or another's) a member project's checkout. A home T3 does not know only
 * warns, so the run can still open in one of the others.
 */
async function runCheckout(backend: RoleBackend, view: TeamView, seam: T3Seam): Promise<string> {
  const team = view.name;
  const home = backend.team.homeOf(team);
  if (home) {
    if (t3ProjectFor(await seam.projects(), home)) return home;
    warn(`role: T3 has no project for ${team}'s home ${home}, so the cwd's checkout is used, or a member project's when the cwd is in a team home; register it with \`ob t3 team home ${team}\``);
  }
  const cwd = await backend.team.cwdRepo();
  const cwdTeam = homeTeamOf(cwd);
  if (!cwdTeam) return cwd;
  const member = memberCheckoutOf(view, await backend.team.checkouts());
  if (member) return member;
  throw new AppError(`${cwd} is team ${cwdTeam}'s home and no member project of ${team} has a checkout on this machine, so ${team}'s run has nowhere to open; give it a home with \`ob t3 team home ${team}\``);
}

/**
 * The T3 request id a run's launch carries. Unique across stores and launches: role_run ids start at 1 in every store,
 * and T3 dedups a launch on its request id (OB-2128), so `ob-role-run-<id>` alone handed a new run an old proof's
 * thread (OS-82). A retry never relaunches the same run (an open run with no thread refuses), so the time part loses
 * nothing. Pure.
 */
export function roleRunRequestId(team: string, role: TeamRole, runId: number, nowMs: number): string {
  return `ob-role-run-${team}-${role}-${runId}-${nowMs.toString(36)}`;
}

/** What `start` did: reused the open run, or opened a new one (`ended` is the run it replaced). */
export interface RoleStartOutcome {
  pinWarning?: string | undefined;
  team: string;
  role: TeamRole;
  run: RoleRun;
  thread_id: string;
  created: boolean;
  /** True when the run was opened on a thread that already existed (`ob t3 <role> --thread`), not launched. */
  adopted?: boolean;
  /** The run ended as gone on the way, when its thread was no longer live. */
  ended: RoleRun | null;
  auto_settle_warning: string | null;
  /** OS-56: the inbox messages a new run's start brief listed, marked read by `role-run-<id>`; empty on a reuse. */
  inbox_ids: number[];
}

export function renderStart(o: RoleStartOutcome, mode: Mode): string {
  if (mode === "json") return JSON.stringify(o, null, 2);
  if (mode === "quiet") return o.thread_id;
  const lines: string[] = [];
  if (o.ended) lines.push(`${o.team} ${o.role}: run ${o.ended.id} ended (gone): its thread ${o.ended.thread_id ?? "(none)"} is no longer live`);
  lines.push(
    o.adopted
      ? `${o.team} ${o.role}: run ${o.run.id} opened on thread ${o.thread_id} (adopted, pinned)`
      : o.created
        ? `${o.team} ${o.role}: run ${o.run.id} opened, thread ${o.thread_id} (pinned)`
        : `${o.team} ${o.role}: run ${o.run.id} is open, thread ${o.thread_id}; nothing launched`,
  );
  return lines.join("\n");
}

/** The refusal for an open run with no thread: being started elsewhere, or a launch that died. Pure. */
function noThreadRefusal(run: RoleRun, title: string): string {
  return (
    `run ${run.id} for ${run.team} ${run.role} has no thread yet: another start is launching it, or its launch died before T3 answered; ` +
    `if no '${title}' thread is in T3 (settle any orphan), clear it with \`ob role end ${run.team} ${run.role}\``
  );
}

/**
 * `ob role start`: reuse the role's open run while its thread is live, else open a run. Also the delivery path, which
 * passes the role's hold it already has; without one the start takes it.
 */
export async function startRoleRun(backend: RoleBackend, teamName: string, role: TeamRole, seam: T3Seam, hold?: RoleHold, adoptionId?: string): Promise<RoleStartOutcome> {
  const team = await requireTeam(backend, teamName);
  requireTeamMachine(backend, team);
  if (!hold) return requireRoleHold(backend, team.name, role, {}, async (h) => {
    const started = await startRoleRun(backend, team.name, role, seam, h);
    if (role === "architect" && started.created && backend.inbox) {
      const { drainRoleInbox } = await import("../role-deliver.ts");
      await drainRoleInbox(backend.inbox, team.name, role, h, seam, started);
    }
    return started;
  });
  const local = t3BaseUrl();
  const host = roleHost(backend);
  const title = teamThreadTitle(team, role);
  const repoPath = () => runCheckout(backend, team, seam);
  let ended: RoleRun | null = null;

  const reuse = async (run: RoleRun): Promise<RoleStartOutcome | null> => {
    const place = runPlace(run, host, local);
    if (place === "elsewhere") throw new AppError(otherHostRefusal(run, host, local));
    if (!run.thread_id) throw new AppError(noThreadRefusal(run, title));
    // An unreachable T3 throws here and nothing changes.
    const read = await readTeamThread(seam, run.thread_id);
    // A run with no machine recorded whose thread this T3 does not know may be live on another machine: never end it.
    if (read.kind === "refused" && place === "unknown") throw new AppError(unknownMachineRefusal(run, host, local));
    // A refused read is a miss: the first keeps the run and refuses, and only a miss 10 minutes after it ends the run.
    if (read.kind === "refused") {
      const step = missStep(run, new Date());
      if (step === "mark") {
        const since = new Date().toISOString();
        await backend.update(team.name, run.id, { missing_since: since });
        throw new MissingThreadError({ ...run, missing_since: since }, since);
      }
      if (step === "wait") throw new MissingThreadError(run, String(run.missing_since));
    }
    if (read.kind !== "live") {
      ended = await backend.update(team.name, run.id, { end_reason: "gone" });
      if (read.kind === "ended") await unpinEnded(seam, run.thread_id);
      return null;
    }
    const touched = await backend.update(team.name, run.id, { ...activityOf(read.thread), ...found(run), ...(place === "unknown" ? { machine: host } : {}) });
    // The run stands whatever this does: repointing the role's agent row needs a checkout (the row's worktree), which the cwd may not be.
    await pointSeat(backend.team.registry, team.name, role, run.thread_id, repoPath).catch((err: unknown) =>
      warn(`role: ${teamRoleAgentId(team.name, role)} still points elsewhere: ${(err as Error).message}`),
    );
    if (place === "here" || adoptionId) await groupRole(backend, seam, touched, run.thread_id, adoptionId ? { verifiedId: adoptionId } : undefined);
    return { team: team.name, role, run: touched, thread_id: run.thread_id, created: false, ended, auto_settle_warning: null, inbox_ids: [] };
  };

  const [open] = await backend.open(team.name, role);
  if (role === "architect" && await pendingHandoff(backend, team.name, hold)) {
    throw new AppError("context handoff pending, check role tick before delivery");
  }
  if (open) {
    const reused = await reuse(open);
    if (reused) return reused;
  }

  // Everything that can refuse is resolved before the marker is written, so a refusal leaves nothing behind.
  const cwd = await repoPath();
  const project = t3ProjectFor(await seam.projects(), cwd);
  if (!project) throw new AppError(`no T3 project is registered for ${cwd}; register the checkout as a T3 project (\`t3 project add ${cwd}\`)`);
  const roleModel = await roleRunModel(backend, role);
  const resolved = await resolveModelAndEffort(seam, project, ROLE_RUN_COMPLEXITY, [{ from: 1, to: 10, model: roleModel }], undefined);
  if ("refusal" in resolved) {
    throw new AppError(`${resolved.refusal.reason}; a role run opens on ${roleModel}, which this machine's T3 must list (\`ob t3 doctor\`)`);
  }

  await keepRoleHold(hold, team.name, role, "no run was opened");
  const marked = await backend.mark(team.name, role, local, host);
  if (!marked.created) {
    // Another start opened a run since the read above: report it, never launch a second.
    const reused = await reuse(marked.run);
    if (reused) return reused;
    throw new AppError(`run ${marked.run.id} for ${team.name} ${role} ended while this start read it; re-run`);
  }
  const run = marked.run;
  const brief = await seedBrief(backend, team.name, role);
  const clientRequestId = roleRunRequestId(team.name, role, run.id, Date.now());
  let threadId: string;
  try {
    const launched = await seam.launch({
      projectId: project.id,
      title,
      message: roleRunSeedMessage(role, brief.text),
      modelSelection: { instanceId: resolved.model.selection.instanceId, model: resolved.model.selection.model },
      runtimeMode: T3_DEFAULT_RUNTIME_MODE,
      workspaceStrategy: { type: "root" },
      clientRequestId,
    });
    threadId = launched.threadId;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // T3 answered with a refusal, or was never asked (no usable credential): no thread exists, so the run ends and the
    // next start is free. `unreachable` also covers a request that timed out in flight, so a thread may exist: kept.
    if (err instanceof T3Error && (err.kind === "refused" || err.kind.startsWith("credential_"))) {
      await backend.update(team.name, run.id, { end_reason: "gone" });
      throw new AppError(`the launch of run ${run.id} failed (${reason}); no thread was made, so the run was ended`);
    }
    throw new AppError(`the launch of run ${run.id} failed (${reason}); the run stays open with no thread. ${noThreadRefusal(run, title)}`);
  }
  const recorded = await backend.update(team.name, run.id, { thread_id: threadId });
  if (recorded.ended_at) {
    // The run was ended (`ob role end`) while this launch was in flight: the new thread belongs to nothing, so it goes.
    await seam.settle(threadId);
    throw new AppError(`run ${run.id} was ended while its thread was launching; thread ${threadId} was settled. Re-run \`ob role start ${team.name} ${role}\``);
  }
  if (brief.noteRun !== null) {
    await backend.noteShown(team.name, brief.noteRun).catch((err: unknown) => warn(`role: the note was delivered but not marked shown: ${(err as Error).message}`));
  }
  if (brief.inboxIds.length > 0) {
    // A failed mark leaves the messages unread: a later delivery queues them into this run, so none is lost.
    await backend
      .readMessages(team.name, role, brief.inboxIds, roleRunHolder(run.id))
      .catch((err: unknown) => warn(`role: the start brief listed the inbox but it was not marked read: ${(err as Error).message}`));
  }
  // The run is recorded and its brief delivered (and marked read), so nothing after this fails the start: a refused pin
  // or row repoint is a warning, as on the reuse path.
  await seam.pin(threadId).catch((err: unknown) => warn(`role: thread ${threadId} is not pinned: ${(err as Error).message}`));
  const settle = await teamAutoSettleOff(seam, threadId);
  await pointSeat(backend.team.registry, team.name, role, threadId, async () => cwd).catch((err: unknown) =>
    warn(`role: ${teamRoleAgentId(team.name, role)} still points elsewhere: ${(err as Error).message}`),
  );
  await groupRole(backend, seam, recorded, threadId, { verifiedId: threadId });
  return {
    team: team.name,
    role,
    run: recorded,
    thread_id: threadId,
    created: true,
    ended,
    auto_settle_warning: settle.autoSettleWarning,
    inbox_ids: brief.inboxIds,
  };
}

export async function acknowledgeHandoff(backend: RoleBackend, team: string, brief: Launch) {
  const role = "architect";
  if (brief.noteRun !== null) await backend.noteShown(team, brief.noteRun);
  if (brief.inboxIds.length) await backend.readMessages(team, role, brief.inboxIds, roleRunHolder(brief.runId));
  for (const id of brief.steps) {
    try {
      await backend.steps.sent(team, role, id, brief.runId);
    } catch (err) {
      if ((await backend.steps.open(team, role)).some(step => step.id === id)) throw err;
    }
  }
}

/** Complete a verified launch, including one whose original response was lost. */
export async function finishHandoff(backend: RoleBackend, seam: T3Seam, run: RoleRun, threadId: string, brief: Launch): Promise<RoleStartOutcome> {
  const { team, role } = run;
  await acknowledgeHandoff(backend, team, brief);
  let pinWarning: string | undefined;
  await seam.pin(threadId).catch(() => { pinWarning = "successor could not be pinned"; });
  const settle = await teamAutoSettleOff(seam, threadId);
  await pointSeat(backend.team.registry, team, role, threadId, async () => runCheckout(backend, await requireTeam(backend, team), seam))
    .catch(() => warn("role: successor registry update failed"));
  await groupRole(backend, seam, run, threadId, { request: brief.clientRequestId });
  return { team, role, run, thread_id: threadId, created: true, ended: null, auto_settle_warning: settle.autoSettleWarning, inbox_ids: brief.inboxIds, pinWarning };
}

/**
 * Open a run on a thread that already exists (`ob t3 <role> <team> --thread <id>`), in place of launching one. The
 * thread must be live. The role's open run is reused when it is on that thread, refused while it holds another live
 * thread, and ended as gone when its thread is not live. The thread is titled, pinned and kept from auto-settling, as
 * a launched run's is.
 */
export async function adoptRoleRun(backend: RoleBackend, teamName: string, role: TeamRole, threadId: string, seam: T3Seam, hold?: RoleHold): Promise<RoleStartOutcome> {
  const team = await requireTeam(backend, teamName);
  requireTeamMachine(backend, team);
  if (!hold) return requireRoleHold(backend, team.name, role, {}, (h) => adoptRoleRun(backend, team.name, role, threadId, seam, h));
  const local = t3BaseUrl();
  const host = roleHost(backend);
  const title = teamThreadTitle(team, role);
  if (role === "architect" && await pendingHandoff(backend, team.name, hold)) throw new AppError("verify the pending context launch with role tick first");
  const read = await readTeamThread(seam, threadId);
  if (read.kind !== "live" || read.thread.threadId !== threadId) throw new AppError(`thread ${threadId} is not a live T3 thread (settled, archived or unknown), so it cannot hold the ${team.name} ${role} run`);
  let ended: RoleRun | null = null;
  const runs = await backend.open(team.name);
  const holder = runs.find((r) => r.role !== role && r.thread_id === threadId);
  if (holder) throw new AppError(`thread ${threadId} is already the ${team.name} ${holder.role}'s run ${holder.id}, so it cannot hold the ${role} run too`);
  const open = runs.find((r) => r.role === role);
  if (open) {
    const place = runPlace(open, host, local);
    if (place === "elsewhere") throw new AppError(otherHostRefusal(open, host, local));
    if (!open.thread_id) throw new AppError(noThreadRefusal(open, title));
    if (open.thread_id === threadId) return startRoleRun(backend, team.name, role, seam, hold, read.thread.threadId);
    const prev = await readTeamThread(seam, open.thread_id);
    if (prev.kind === "live") {
      throw new AppError(`${team.name} ${role} already has run ${open.id} live in thread ${open.thread_id}; end it first with \`ob role end ${team.name} ${role}\``);
    }
    if (prev.kind === "refused" && place === "unknown") throw new AppError(unknownMachineRefusal(open, host, local));
    ended = await backend.update(team.name, open.id, { end_reason: "gone" });
    if (prev.kind === "ended") await unpinEnded(seam, open.thread_id);
  }
  const marked = await backend.mark(team.name, role, local, host);
  if (!marked.created) throw new AppError(`another start opened run ${marked.run.id} for ${team.name} ${role} while this one ran; re-run`);
  const recorded = await backend.update(team.name, marked.run.id, { thread_id: threadId, ...activityOf(read.thread) });
  if (recorded.ended_at) throw new AppError(`run ${recorded.id} was ended while thread ${threadId} was being adopted; re-run`);
  // The run is recorded, so nothing after this fails the adopt: each step that is refused is a warning.
  if (read.thread.title !== title) await seam.rename(threadId, title).catch((err: unknown) => warn(`role: thread ${threadId} keeps its title: ${(err as Error).message}`));
  await seam.pin(threadId).catch((err: unknown) => warn(`role: thread ${threadId} is not pinned: ${(err as Error).message}`));
  const settle = await teamAutoSettleOff(seam, threadId);
  await pointSeat(backend.team.registry, team.name, role, threadId, () => runCheckout(backend, team, seam)).catch((err: unknown) =>
    warn(`role: ${teamRoleAgentId(team.name, role)} still points elsewhere: ${(err as Error).message}`),
  );
  await groupRole(backend, seam, recorded, threadId, { verifiedId: read.thread.threadId });
  return { team: team.name, role, run: recorded, thread_id: threadId, created: true, adopted: true, ended, auto_settle_warning: settle.autoSettleWarning, inbox_ids: [] };
}

/** The activity a thread header reports: its item count and when it last changed. Pure. */
function activityOf(thread: { itemCount?: number; updatedAt?: string }): RoleRunPatch {
  return {
    ...(thread.itemCount === undefined ? {} : { item_count: thread.itemCount }),
    ...(thread.updatedAt ? { last_activity_at: thread.updatedAt } : {}),
  };
}

/** One run in `status`: the record, and what its thread reads as now. */
interface RoleStatusEntry {
  run: RoleRun;
  /** T3's status word, `settled`, `archived`, `gone` (T3 no longer knows it), `launching` (no thread yet), or `other-host`. */
  thread: string;
  error: string | null;
}

async function statusOf(run: RoleRun, local: string, seam: () => Promise<T3Seam>, backend: RoleBackend): Promise<RoleStatusEntry> {
  const host = roleHost(backend);
  const place = runPlace(run, host, local);
  if (place === "elsewhere") return { run, thread: "other-host", error: otherHostRefusal(run, host, local) };
  if (!run.thread_id) return { run, thread: "launching", error: null };
  let header: Awaited<ReturnType<typeof readThreadHeader>>;
  try {
    header = await readThreadHeader(await seam(), run.thread_id);
  } catch (err) {
    if (err instanceof T3Error && err.kind === "refused") {
      // A run with no machine recorded may be live on another machine's T3.
      return place === "unknown" ? { run, thread: "other-host", error: unknownMachineRefusal(run, host, local) } : { run, thread: "gone", error: null };
    }
    return { run, thread: "unread", error: `could not read thread ${run.thread_id}: ${(err as Error).message}` };
  }
  const thread = header.archived ? "archived" : header.settled ? "settled" : header.status;
  const live = !header.archived && !header.settled;
  return { run: await backend.update(run.team, run.id, { ...activityOf(header), ...(live ? found(run) : {}), ...(place === "unknown" ? { machine: host } : {}) }), thread, error: null };
}

function renderStatus(team: string, entries: readonly RoleStatusEntry[], mode: Mode): string {
  if (mode === "json") return JSON.stringify({ team, runs: entries }, null, 2);
  if (mode === "quiet") return entries.map((e) => e.run.thread_id ?? "").filter(Boolean).join("\n");
  if (entries.length === 0) return `${team}: no open role runs (start one with \`ob role start ${team} <role>\`)`;
  return entries
    .map((e) => {
      const r = e.run;
      const items = r.item_count === null ? "" : `, ${r.item_count} items`;
      const context = r.context_tokens === null ? "" : `, ${r.context_tokens} context tokens`;
      const missing = e.thread === "gone" && r.missing_since ? `, missing since ${r.missing_since}` : "";
      return `${team} ${r.role}: run ${r.id}, thread ${r.thread_id ?? "(none)"} ${e.thread}${missing}${items}${context}; started ${r.started_at}, last activity ${r.last_activity_at}`;
    })
    .join("\n");
}

/**
 * `ob role end`: end the role's open run on this machine's T3; refused when it has none or it is on another machine. It
 * waits for the role's hold, so it never settles a thread a delivery is sending into, and a message in the thread's T3
 * queue does not refuse it: a person asked.
 */
export async function endOpenRoleRun(
  backend: RoleBackend,
  teamName: string,
  role: TeamRole,
  reasonRaw: string | undefined,
  seam: () => Promise<T3Seam>,
  wait: RoleHoldWait = {},
): Promise<RoleRun | { cancelled: true; thread_id: null; end_reason: null; ended_at: null }> {
  const reason = parseEndReason(reasonRaw ?? "manual");
  const team = await requireTeam(backend, teamName);
  return requireRoleHold(backend, team.name, role, wait, async (hold) => {
    const [run] = await backend.open(team.name, role);
    const pending = role === "architect" ? await pendingHandoff(backend, team.name) : null;
    if (pending?.launch) throw new AppError("verify the pending context launch with role tick first");
    if (pending && (run || reason !== "context")) {
      await cancelRecovery(backend, team.name, hold);
      if (!run) return { cancelled: true, thread_id: null, end_reason: null, ended_at: null };
    }
    if (!run) throw new AppError(`${team.name} ${role} has no open run`);
    const local = t3BaseUrl();
    const host = roleHost(backend);
    // A run with no machine recorded may still be ended here: a person asked, and it is the way out for one whose thread is gone.
    if (runPlace(run, host, local) === "elsewhere") throw new AppError(otherHostRefusal(run, host, local));
    if (!run.thread_id) return recordRoleEnd(backend, team.name, run, reason, null);
    const s = await seam();
    await keepRoleHold(hold, team.name, role, `run ${run.id} was not ended`);
    try {
      await s.settle(run.thread_id);
    } catch (err) {
      // A thread T3 no longer knows needs no settle; anything else (T3 unreachable) changes nothing.
      if (!(err instanceof T3Error && err.kind === "refused")) throw err;
      if (reason === "context") {
        if (err.code !== "thread_not_found") throw err;
        return recordRoleEnd(backend, team.name, run, reason, null);
      }
    }
    return recordRoleEnd(backend, team.name, run, reason, s);
  });
}

/**
 * Record the end of a run whose thread is settled or gone: unpin the thread (`s` null: nothing to unpin), record the end
 * (which releases the run's lease), and drop the role's agent row when it still points at the thread. The caller has the
 * role's hold.
 */
export async function recordRoleEnd(backend: RoleBackend, team: string, run: RoleRun, reason: RoleRunEndReason, s: T3Seam | null): Promise<RoleRun> {
  if (run.thread_id && s) {
    await s.unpin(run.thread_id).catch((err: unknown) => warn(`role: thread ${run.thread_id} is settled but still pinned: ${(err as Error).message}`));
  }
  const ended = await backend.update(team, run.id, { end_reason: reason });
  // A row left on the settled thread would keep catching handoff notes (a sentinel outranks the architect).
  const rowId = teamRoleAgentId(team, run.role);
  try {
    if (run.thread_id && (await backend.team.registry.read(rowId))?.session_id === run.thread_id) await backend.team.dropRow(rowId);
  } catch (err) {
    if (reason !== "context" || run.role !== "architect") throw err;
    warn("role: predecessor ended but its registry row could not be removed");
  }
  return ended;
}

/**
 * `ob role start <team> <role>`, `ob role status <team> [<role>]`, `ob role end <team> <role> [--reason <r>]`, and
 * `ob role tick [--team <t>]` (OS-67), which needs `tick`: its findings and inbox.
 */
export async function runRoleCommand(ctx: RoleRunCtx, backend: RoleBackend, seam?: T3Seam, tick?: TickBackend): Promise<void> {
  const sub = ctx.args[0];
  if (!sub) throw new UsageError(`role needs a subcommand: ${ROLE_SUBCOMMANDS}`);
  if (!ROLE_SUBCOMMANDS.split("|").includes(sub)) throw new UsageError(`unknown role subcommand '${sub}' (${ROLE_SUBCOMMANDS})`);
  refuseUnreadFlags(`ob role ${sub}`, ctx.flags, flagsFor(sub));
  const lazySeam = async () => seam ?? (await t3Seam());
  if (sub === "tick") {
    if (ctx.args.length > 1) throw new UsageError(`role tick takes no arguments (name teams with --team), got: ${ctx.args.slice(1).join(" ")}`);
    if (!tick) throw new AppError("role tick has no findings source here");
    await runRoleTick(ctx, tick, lazySeam);
    return;
  }
  const team = ctx.args[1];
  if (!team) throw new UsageError(`role ${sub} requires a <team>`);
  const roleArg = ctx.args[2];
  if (sub === "next") {
    await runRoleNext(ctx, backend, team, parseTeamRole(roleArg, "<role>"));
    return;
  }
  if (sub === "activity" || sub === "idle") {
    const usage = `role ${sub} <team> architect${sub === "idle" ? " <observed-revision>" : ""}`;
    if (roleArg !== "architect" || ctx.args.length !== (sub === "activity" ? 3 : 4)) {
      throw new UsageError(`usage: ${usage}`);
    }
    if (sub === "activity") {
      const activity = await backend.activity(team);
      print(ctx.mode === "json" ? JSON.stringify(activity) :
        `revision ${activity.revision} idleRevision ${activity.idleRevision} idle ${activity.idle}`);
    } else {
      const raw = ctx.args[3]!;
      const revision = Number(raw);
      if (!raw || /[^0-9]/.test(raw) || !isArchitectRevision(revision)) {
        throw new UsageError(`<observed-revision> must be decimal digits in 0..${MAX_ARCHITECT_REVISION}`);
      }
      const result = await backend.idle(team, revision);
      print(ctx.mode === "json" ? JSON.stringify(result) : "accepted");
    }
    return;
  }
  if (ctx.args.length > 3) throw new UsageError(`role ${sub} takes <team> <role>, got: ${ctx.args.slice(1).join(" ")}`);

  if (sub === "status") {
    const role = roleArg === undefined ? undefined : parseTeamRole(roleArg, "<role>");
    await requireTeam(backend, team);
    const local = t3BaseUrl();
    const entries: RoleStatusEntry[] = [];
    for (const run of await backend.open(team, role)) entries.push(await statusOf(run, local, lazySeam, backend));
    print(renderStatus(team, entries, ctx.mode));
    for (const e of entries) {
      if (!e.error) continue;
      warn(`role: ${e.error}`);
      ctx.exit = 1;
    }
    return;
  }

  const role = parseTeamRole(roleArg, "<role>");
  if (sub === "brief") {
    const facts = await gatherRoleBrief(briefSeams(backend), team, role, new Date());
    print(renderBriefOutput(facts, ctx.mode));
    // Marked only after the print, so a brief that never reached the reader leaves the note waiting.
    if (facts.note && ctx.flags.peek !== true) await backend.noteShown(team, facts.note.run_id);
    return;
  }
  if (sub === "note") {
    const body = bodyFromFlags({ body: ctx.flags.body, "body-file": ctx.flags["body-file"] });
    if (body === undefined) throw new UsageError(`role note needs --body-file <path> or --body "<text>"`);
    // Refused here too, so a client never sends a note the server would refuse.
    checkRoleNote(body);
    const run = await backend.note(team, role, body);
    if (ctx.mode === "json") print(JSON.stringify({ team, role, run_id: run.id, note_at: run.note_at, lines: roleNoteLines(body) }, null, 2));
    else if (ctx.mode !== "quiet") print(`${team} ${role}: note stored on run ${run.id} (${roleNoteLines(body)} lines); the next \`ob role brief\` shows it once`);
    return;
  }
  if (sub === "start") {
    const outcome = await startRoleRun(backend, team, role, await lazySeam());
    print(renderStart(outcome, ctx.mode));
    if (outcome.auto_settle_warning) {
      warn(outcome.auto_settle_warning);
      ctx.exit = 1;
    }
    return;
  }

  const ended = await endOpenRoleRun(backend, team, role, ctx.flags.reason, lazySeam);
  if ("cancelled" in ended) {
    if (ctx.mode === "json") print(JSON.stringify({ team, role, run: null, recoveryCancelled: true }));
    else if (ctx.mode !== "quiet") print(`${team} ${role}: pending recovery cancelled`);
    return;
  }
  if (ctx.mode === "json") print(JSON.stringify({ team, role, run: ended }, null, 2));
  else if (ctx.mode !== "quiet") {
    const thread = ended.thread_id ? `, thread ${ended.thread_id} settled` : "";
    print(`${team} ${role}: run ${ended.id} ended (${ended.end_reason})${thread}; lease ${roleRunLeaseKey(team, role)} released`);
  }
}

const ROLE_NEXT_USAGE = 'role next <team> <role> [add "<step>" [--ticket <ref>] | done <id> [--note "<text>"] | drop <id> --note "<why>"]';

/** `ob role next <team> <role> [add|done|drop ...]`: store, list or close a role's planned next steps. */
async function runRoleNext(ctx: RoleRunCtx, backend: RoleBackend, team: string, role: TeamRole): Promise<void> {
  const [, , , action, arg, ...rest] = ctx.args;
  if (rest.length > 0) throw new UsageError(`${ROLE_NEXT_USAGE}; got extra: ${rest.join(" ")}`);
  const note = typeof ctx.flags.note === "string" ? ctx.flags.note : undefined;
  const ticket = typeof ctx.flags.ticket === "string" ? ctx.flags.ticket : undefined;
  if (action === undefined) {
    if (ctx.flags.note !== undefined || ctx.flags.ticket !== undefined) throw new UsageError(`listing takes no flags (${ROLE_NEXT_USAGE})`);
    const steps = await backend.steps.open(team, role);
    if (ctx.mode === "json") print(JSON.stringify({ team, role, steps }, null, 2));
    else if (ctx.mode === "quiet") print(steps.map((s) => String(s.id)).join("\n"));
    else print(steps.length === 0 ? `${team} ${role}: no open steps` : steps.map(stepLine).join("\n"));
    return;
  }
  if (action === "add") {
    if (arg === undefined) throw new UsageError(`role next add needs the step text (${ROLE_NEXT_USAGE})`);
    if (note !== undefined) throw new UsageError("role next add takes --ticket, not --note");
    // Refused here too, so a client never sends a step the server would refuse.
    const body = checkStepBody(arg);
    const step = await backend.steps.add(team, role, { body, ticket: ticket ?? null });
    if (ctx.mode === "json") print(JSON.stringify(step, null, 2));
    else if (ctx.mode === "quiet") print(String(step.id));
    else print(`${team} ${role}: step ${step.id} stored; the brief lists it and the tick sends it until it is closed`);
    return;
  }
  if (action === "done" || action === "drop") {
    if (ticket !== undefined) throw new UsageError(`role next ${action} takes --note, not --ticket`);
    const id = parseStepId(arg);
    if (action === "drop" && !note?.trim()) throw new UsageError(`role next drop needs --note "<why>"`);
    const step = await backend.steps.close(team, role, id, action === "done" ? "done" : "dropped", note ?? null);
    if (ctx.mode === "json") print(JSON.stringify(step, null, 2));
    else if (ctx.mode !== "quiet") print(`${team} ${role}: step ${step.id} ${step.close_reason}`);
    return;
  }
  throw new UsageError(`unknown role next action '${action}' (${ROLE_NEXT_USAGE})`);
}

function renderBriefOutput(facts: RoleBriefFacts, mode: Mode): string {
  if (mode === "json") return JSON.stringify(facts, null, 2);
  return renderRoleBrief(facts);
}

/** The role hold as a lease in the store. */
function storeRoleHold(store: Database | Store): RoleHoldBackend {
  return {
    acquire: async (resource, holder, ttlS) => (await acquireLease(store, resource, holder, ttlS)).ok,
    refresh: (resource, holder) =>
      heartbeatLease(store, resource, holder).catch((err: unknown) => {
        if (err instanceof LeaseExpiredError) return false;
        throw err;
      }),
    release: (resource, holder) => releaseLease(store, resource, holder),
  };
}

/** The role backend on this machine: the runs, the team and the inbox from the store. */
export function storeRoleBackend(store: Database | Store): RoleBackend {
  return {
    team: storeTeamBackend(store),
    night: now => readNightLock(store, now),
    inbox: storeInboxBackend(store),
    open: (team, role) => openRoleRuns(store, team, role),
    mark: (team, role, t3Host, machine) => markRoleRun(store, { team, role, t3Host, machine }),
    update: (team, id, patch) => updateRoleRun(store, team, id, patch),
    briefFacts: (team, role) => roleBriefStoreFacts(store, team, role),
    noteShown: (team, runId) => markRoleNoteShown(store, team, runId),
    note: (team, role, body) => writeRoleNote(store, team, role, body),
    readMessages: (team, role, ids, by) => markRoleMessagesRead(store, team, role, ids, by),
    activity: (team) => architectActivity(asStore(store), team),
    idle: (team, revision) => acceptArchitectIdle(asStore(store), team, revision),
    steps: {
      add: (team, role, step) => addRoleStep(store, team, role, step),
      open: (team, role) => openRoleSteps(store, team, role),
      close: (team, role, id, reason, note) => closeRoleStep(store, team, role, id, reason, note),
      sent: (team, role, id, runId) => markRoleStepSent(store, team, role, id, runId),
    },
    hold: storeRoleHold(store),
    configIo: storeConfigIo(store),
  };
}

/** `ob role tick` on this machine: the teams, the findings and the inbox from the store. */
export function storeTickBackend(store: Database | Store): TickBackend {
  const team = storeTeamBackend(store);
  return {
    role: storeRoleBackend(store),
    inbox: storeInboxBackend(store),
    teams: () => team.list(),
    checkouts: async () => parseJsonMap(await settingFor(store, "repo_checkouts")),
    findings: (name, usage) => tickFindings(store, name, new Date(), usage),
    dependencyReleases: name => reconcileDependencyReleases(asStore(store), name),
    staleBuilder: (name, hint) => recordStaleBuilder(store, name, hint),
    conflicts: async () => storeConflictSource(store),
    night: () => readNightLock(store),
    // OS-311: the scheduled jobs straight on the store.
    schedules: {
      tick: (input) => tickScheduledJobs(store, input),
      finish: (runId, outcome) => finishScheduledJobRun(store, runId, outcome),
    },
  };
}

/** `ob role` on this machine: the runs and the team from the store. */
export async function cmdRole(ctx: Ctx): Promise<void> {
  const store = ctx.store ?? ctx.db;
  await runRoleCommand(ctx, storeRoleBackend(store), undefined, storeTickBackend(store));
}
