// `ob role tick [--team <t>[,<t>...]]` (OS-67): one pass of the 15 minute client job. For each team whose checkout is on
// this machine it writes the store's findings into the architect's inbox (see ../role-tick.ts), then delivers the
// architect's unread messages with `deliverToRole`. No unread messages after the writes is one line and no T3 call.
// Then it ends idle role runs and quiet sentinel or muse runs at the context cap, each leaving a note.
// OS-213: a building builder whose thread is past the same cap is one architect message asking for its relaunch.
// OS-48: before delivering, it test-merges the team's running branches here; each conflicting pair goes to the sentinel.
// OS-259: the pair's loser is paused, and told to go on once its winner has landed.
// OS-311: first of all it claims the due scheduled jobs (`ob schedule`): a role job's prompt lands in the team role's
// inbox and is delivered by the same pass (architect, sentinel or muse). A command job claimed for this host runs here
// after every team's delivery, so a slow one never holds a delivery up: `sh -c`, all of them at once, each outcome
// recorded back on its run. A failing job never stops the rest of the tick.
//
// One procedure serves the store and the API client: each passes a `TickBackend` for the data. T3 is the caller's.
import { homedir, hostname } from "node:os";
import type { ClaimedCommand, ScheduleTickResult } from "../scheduled-jobs.ts";
import { runClaimedCommand, type CommandOutcome } from "../schedule-run.ts";
import type { Flags } from "../ctx.ts";
import { UsageError } from "../errors.ts";
import { print, warn, type Mode } from "../output.ts";
import { deliverToRole, nightLockedUntil, renderDelivery, type DeliverOutcome } from "../role-deliver.ts";
import { tickNightUntil, type NightRead } from "../night.ts";
import { pendingHandoff, reconcileHandoff } from "../role-handoff.ts";
import { contextTokens, endPass, newestCompletedAt, queuedCount, readThread, renderEndResult, ROLE_CONTEXT_END_TOKENS, type EndPassDeps, type EndPassResult } from "../role-end.ts";
import { busyReason } from "../role-busy.ts";
import { roleHost, runPlace } from "../role-run.ts";
import { ROLE_STEP_MAX_SENDS, ROLE_STEP_WAKE_MS, stepWakeKey, stepWakeMessage, type RoleStep } from "../role-step.ts";
import { t3BaseUrl } from "../t3/client.ts";
import { builderContextFindings, TICK_FROM, tickClientKey, type TickFinding } from "../role-tick.ts";
import { dispatchUsage, type DispatchUsage } from "../usage-gate.ts";
import { resolveRepoWith } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import {
  conflictKey,
  conflictMessage,
  conflictNote,
  findBranchConflicts,
  lastYieldId,
  openYields,
  pairHandled,
  pairHeads,
  pickLoser,
  renderConflict,
  resumeKey,
  resumeMessage,
  resumeNotice,
  rowThread,
  yieldMessage,
  type ConflictSource,
  type PauseOutcome,
} from "../../../../platform/cli-coord/src/spinoff-conflicts.ts";
import { IN_FLIGHT } from "../../../../platform/cli-coord/src/spinoff-vocab.ts";
import type { OverlapRow } from "../../../../platform/cli-coord/src/spinoff-overlap.ts";
import { worktreeRepoOf, type T3Seam } from "../t3/dispatch.ts";
import type { TeamRole, TeamView } from "../team.ts";
import type { InboxBackend } from "./inbox.ts";
import type { RoleBackend } from "./role.ts";

/** The role a tick acts for. */
const TICK_ROLE = "architect" as const;
/** OS-48: who a branch conflict goes to. */
const CONFLICT_ROLE = "sentinel" as const;
/** OS-311: the third role a scheduled job can prompt; delivered when it has unread messages. */
const MUSE_ROLE = "muse" as const;
/** The roles a planned next step wakes, and who its message is from. */
const STEP_ROLES = [TICK_ROLE, CONFLICT_ROLE, MUSE_ROLE] as const;
const STEP_FROM = "ob role tick";

/** OS-311: the scheduled job claim and finish, on the store or over the API. */
export interface ScheduleBackend {
  tick(input: { host: string; night_locked: boolean }): Promise<ScheduleTickResult>;
  finish(runId: number, outcome: CommandOutcome): Promise<unknown>;
}

/** OS-311: what the tick's scheduled job pass did. */
export interface ScheduleTickSummary {
  host: string;
  night_locked: boolean;
  fired: ScheduleTickResult["fired"];
  skipped: ScheduleTickResult["skipped"];
  deferred: ScheduleTickResult["deferred"];
  failed: ScheduleTickResult["failed"];
  reaped: ScheduleTickResult["reaped"];
  commands: Array<ClaimedCommand & CommandOutcome & { finish_error: string | null }>;
  error: string | null;
}

/** OS-311: what the schedule pass may be given in a test: the host, the command runner. */
export interface ScheduleDeps {
  host?: string;
  /** The tick's one read of the good-night lock; absent, this machine's file is read. */
  nightLocked?: boolean;
  runCommand?: (job: ClaimedCommand) => Promise<CommandOutcome>;
}

/** Where a tick's data lives: the store on this machine, or the API. */
export interface TickBackend {
  role: RoleBackend;
  inbox: InboxBackend;
  teams(): Promise<TeamView[]>;
  /** The `repo_checkouts` setting, parsed. */
  checkouts(): Promise<Record<string, string>>;
  /** `usage` is the dispatch gate's lines as read on this machine, where T3's usage cache is. */
  findings(team: string, usage: DispatchUsage): Promise<TickFinding[]>;
  dependencyReleases(team: string): Promise<import("../pending-dependency-release.ts").ReleaseResult>;
  staleBuilder(team: string, hint: Pick<TickFinding, "ref" | "stamp">): Promise<number | null>;
  /** OS-48: the branch conflict check's rows, checkouts and notes; absent, the tick checks no branches. */
  conflicts: () => Promise<ConflictSource>;
  /** OS-311: the scheduled jobs; absent, the tick claims none. */
  schedules?: ScheduleBackend;
  /** The shared good-night lock; absent, the tick reads only this machine's file. */
  night?: () => Promise<NightRead>;
}

interface TickCtx {
  mode: Mode;
  flags: Flags;
  exit?: number | undefined;
}

/** What one team's pass did. */
interface TickTeamResult {
  team: string;
  skipped: string | null;
  written: Array<{ id: number; kind: string; ref: string }>;
  /** OS-48: the conflicting pairs whose sentinel message this pass wrote, and the git failures it only warned about. */
  conflicts: Array<{ id: number; line: string }>;
  /** OS-259: the paused rows this pass told to go on, each with its resume notice. */
  resumed: Array<{ id: number; line: string }>;
  conflict_warnings: string[];
  unread: number;
  night_lock_until: string | null;
  delivery: DeliverOutcome | null;
  /** OS-48: the sentinel's unread messages after the writes, and what delivering them did. */
  sentinel_unread: number;
  sentinel_delivery: DeliverOutcome | null;
  /** OS-311: the muse's unread messages (a scheduled prompt) and what delivering them did. */
  muse_unread: number;
  muse_delivery: DeliverOutcome | null;
  /** The planned next steps this pass sent, one message per role. */
  steps: StepWake[];
  /** OS-57: what the end pass did with each of the team's open role runs. */
  ended: EndPassResult[];
  error: string | null;
}

/**
 * A team's checkout on this machine: the first member project that resolves (an existing path, its `repo_checkouts`
 * entry, else in a team folder or at `~/dev/<id>`), a worktree read as its repo. Null when none does. Pure aside from the directory tests.
 */
function teamCheckout(team: Pick<TeamView, "members">, checkouts: Record<string, string>, home: string = homedir()): string | null {
  for (const id of team.members) {
    try {
      const resolved = resolveRepoWith(checkouts, id, home);
      return worktreeRepoOf(resolved) ?? resolved;
    } catch {
      // not on this machine: try the next member
    }
  }
  return null;
}

/** The `--team` flag as names: a comma-separated list, each trimmed; none means every team. */
function teamNames(raw: string | boolean | undefined): string[] | null {
  if (raw === undefined) return null;
  if (typeof raw !== "string" || !raw.trim()) throw new UsageError("--team needs a team name (or a comma-separated list)");
  return raw.split(",").map((t) => t.trim()).filter(Boolean);
}

function oneLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
}

/**
 * OS-48: test-merge the team's running branches in this machine's checkouts and write one sentinel message per
 * conflicting pair, reported once while it is handled however its heads move, and again (OS-263) only when it conflicts on
 * new heads after its loser was resumed. A new message also notes
 * both tickets. Git failures are warnings on the result, never a failed tick.
 *
 * OS-259: first, every paused row whose winners have all landed or stopped is told to check its target and go on (one resume
 * notice each). Then for each new pair the loser (pickLoser) is stopped and told to wait, unless an earlier pair
 * already paused it, and the message says who won and who pauses.
 */
async function tickConflicts(backend: TickBackend, result: TickTeamResult, source: ConflictSource, rows: OverlapRow[], seam: () => Promise<T3Seam>): Promise<void> {
  const team = result.team;
  const check = await findBranchConflicts(rows, { ...source, team });
  result.conflict_warnings.push(...check.warnings);
  const sentinel = await backend.inbox.list(team, CONFLICT_ROLE, true);
  const open = openYields(sentinel);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const warnOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  // A winner is gone once its row stopped running, or its branch landed on origin/main or left origin (deleted on merge).
  const stillRunning = (id: number): boolean => {
    const r = byId.get(id);
    return !!r && IN_FLIGHT.has(r.status) && !check.landed.some((l) => l.row === id) && !check.unpushed.some((u) => u.row === id);
  };
  for (const [loser, winners] of open) {
    const row = byId.get(loser);
    if (!row || !IN_FLIGHT.has(row.status) || winners.some(stillRunning)) continue;
    const refs = winners.map((w) => byId.get(w)?.ticket_ref ?? `row ${w}`);
    const pause = lastYieldId(sentinel, loser);
    const key = resumeKey(loser, winners, pause);
    const thread = rowThread(row);
    let told = false;
    if (thread) {
      try {
        // The request id names the thread: T3 dedups ids across every thread, and row ids restart in each store (OS-212).
        await (await seam()).send({ threadId: thread, message: resumeMessage(row.ticket_ref, refs), mode: "queue", clientRequestId: `ob-resume-${thread}-${loser}-${[...winners].sort((x, y) => x - y).join("-")}-${pause}` });
        told = true;
      } catch (e) {
        // The notice says to resume it by hand, so a thread that never takes the message is not retried forever.
        result.conflict_warnings.push(`conflicts: resume of ${row.ticket_ref} failed: ${warnOf(e)}`);
      }
    }
    const { message, created } = await backend.inbox.send({ team, role: CONFLICT_ROLE, from: TICK_FROM, kind: "message", ref: row.ticket_ref, body: resumeNotice(row.ticket_ref, loser, refs, told), clientKey: key });
    open.delete(loser);
    if (created) result.resumed.push({ id: message.id, line: `resume: ${row.ticket_ref} after ${refs.join(", ")}` });
  }
  for (const c of check.conflicts) {
    // OS-263: a pair still being handled, or unchanged since it was posted, is not posted again.
    if (pairHandled(c, sentinel, open)) continue;
    // A priority that cannot be read decides nothing: the pair waits for the next tick rather than rank it as none.
    let pa: number | null, pb: number | null;
    try {
      [pa, pb] = await Promise.all([source.priority(c.a), source.priority(c.b)]);
    } catch (e) {
      result.conflict_warnings.push(`conflicts: priority of ${c.a.ref} or ${c.b.ref} failed: ${warnOf(e)}; the pair waits`);
      continue;
    }
    const { winner, loser } = pickLoser(c, pa, pb);
    const [pw, pl] = winner === c.a ? [pa, pb] : [pb, pa];
    let pause: PauseOutcome = "by-hand";
    if (open.has(loser.row)) pause = "already";
    else if (loser.thread) {
      try {
        const s = await seam();
        // Stop the turn it is in, best effort: an idle thread has nothing to stop. The message is what pauses it.
        await s.interrupt(loser.thread).catch(() => {});
        await s.send({ threadId: loser.thread, message: yieldMessage(c, winner, loser, pw, pl), mode: "queue", clientRequestId: `ob-yield-${loser.thread}-${loser.row}-${winner.row}-${pairHeads(c).replace(":", "-")}` });
        pause = "paused";
      } catch (e) {
        // The pair is still posted, saying the pause did not reach the thread, so someone is told to pause it by hand.
        result.conflict_warnings.push(`conflicts: pause of ${loser.ref} failed: ${warnOf(e)}`);
        pause = "unreached";
      }
    }
    const { message, created } = await backend.inbox.send({
      team,
      role: CONFLICT_ROLE,
      from: TICK_FROM,
      kind: "message",
      ref: c.a.ref,
      body: conflictMessage(c, winner, loser, pw, pl, pause),
      clientKey: conflictKey(c, loser.row),
    });
    if (!created) continue;
    open.set(loser.row, [...(open.get(loser.row) ?? []), winner.row]);
    result.conflicts.push({ id: message.id, line: `${renderConflict(c)}; ${loser.ref} gives way to ${winner.ref}` });
    // The message is the record; a note that cannot be written (no such item) is a warning, never a lost second note.
    for (const side of ["a", "b"] as const) {
      try {
        await source.note(c[side], conflictNote(c, side, loser));
      } catch (e) {
        result.conflict_warnings.push(`conflicts: note on ${c[side].ref} failed: ${warnOf(e)}`);
      }
    }
  }
}

/** A step wake this pass wrote: the role's message and the steps it sends, to the open run (null: none was open). */
interface StepWake {
  role: TeamRole;
  message_id: number;
  step_ids: number[];
  run_id: number | null;
}

/**
 * The roles a planned next step wakes. An open step is due for a role with no open run, or for a quiet open run here
 * whose last turn completed 15 minutes ago and that was not sent it yet. A step sent to two runs is never due again.
 * Each role with due steps gets one inbox message, which the delivery below sends. A role with no open step costs no T3
 * call; a run on another machine is skipped before anything is written.
 */
async function tickSteps(backend: TickBackend, team: string, seam: () => Promise<T3Seam>, now: () => number, warnings: string[]): Promise<StepWake[]> {
  const open = (await backend.role.steps.open(team)).filter((s) => s.sent_runs.length < ROLE_STEP_MAX_SENDS);
  if (open.length === 0) return [];
  const wakes: StepWake[] = [];
  const host = roleHost(backend.role);
  const local = t3BaseUrl();
  for (const role of STEP_ROLES) {
    const steps = open.filter((s) => s.role === role);
    if (steps.length === 0) continue;
    // One role's failure (T3 out of reach, a role no longer bound) is a warning, so the team's findings still go out.
    try {
      if (role === TICK_ROLE && await pendingHandoff(backend.role, team)) continue;
      const wake = await stepWake(backend, team, role, steps, seam, now, host, local);
      if (wake) wakes.push(wake);
    } catch (e) {
      warnings.push(`steps: ${role}: ${oneLine(e)}`);
    }
  }
  return wakes;
}

/** One role's wake: its due steps stored as one inbox message, or null when none is due. */
async function stepWake(
  backend: TickBackend,
  team: string,
  role: TeamRole,
  steps: RoleStep[],
  seam: () => Promise<T3Seam>,
  now: () => number,
  host: string,
  local: string,
): Promise<StepWake | null> {
  const [run] = await backend.role.open(team, role);
  let due = steps;
  if (run) {
    if (runPlace(run, host, local) === "elsewhere" || !run.thread_id) return null;
    const s = await seam();
    const read = await readThread(s, run.thread_id);
    // A thread T3 no longer knows, or one already settled, is the end pass's to record; the next tick starts a run.
    if (!read || read.thread.settled || read.thread.archived) return null;
    if (busyReason(read.thread, await queuedCount(s, run.thread_id)) !== null) return null;
    const last = Date.parse(newestCompletedAt(read.recentRuns ?? []) ?? run.started_at);
    if (now() - last < ROLE_STEP_WAKE_MS) return null;
    due = steps.filter((st) => !st.sent_runs.includes(run.id));
  }
  if (due.length === 0) return null;
  const { message, created } = await backend.inbox.send({
    team,
    role,
    from: STEP_FROM,
    kind: "message",
    ref: null,
    body: stepWakeMessage(team, role, due),
    clientKey: stepWakeKey(team, role, due, run?.id ?? null),
  });
  // A message stored and read before is not a new wake: the delivery below has nothing to carry.
  if (!created && message.read_at !== null) return null;
  return { role, message_id: message.id, step_ids: due.map((st) => st.id), run_id: run?.id ?? null };
}

/** Record each woken step as sent to the run its role's delivery reached, when that delivery carried the wake message. */
async function markStepsSent(backend: TickBackend, result: TickTeamResult): Promise<void> {
  const byRole: Record<string, DeliverOutcome | null> = { [TICK_ROLE]: result.delivery, [CONFLICT_ROLE]: result.sentinel_delivery, [MUSE_ROLE]: result.muse_delivery };
  for (const w of result.steps) {
    const d = byRole[w.role];
    if (!d || (d.kind !== "queued" && d.kind !== "started") || !d.ids.includes(w.message_id)) continue;
    for (const id of w.step_ids) {
      try {
        await backend.role.steps.sent(result.team, w.role, id, d.run.id);
      } catch (e) {
        result.conflict_warnings.push(`steps: step ${id} was sent but not recorded: ${oneLine(e)}`);
      }
    }
  }
}

/** One team's pass, recorded on `result` as it goes, so a failure part way keeps what was written. Throws on a failure. */
async function tickTeam(
  backend: TickBackend,
  result: TickTeamResult,
  checkout: string,
  seam: () => Promise<T3Seam>,
  readContext: (threadId: string) => number | null,
  nightUntil: string | null,
  now: () => number = Date.now,
): Promise<void> {
  const team = result.team;
  // The team's spinoff rows, read once for the context check and the conflict check. Both are best-effort: a
  // failure warns and never keeps the architect's other findings from being delivered.
  let source: ConflictSource | null = null;
  let rows: OverlapRow[] = [];
  try {
    source = await backend.conflicts();
    rows = await source.rows(team);
  } catch (e) {
    source = null;
    result.conflict_warnings.push(`conflicts: ${e instanceof Error ? e.message : String(e)}`);
  }
  // OS-213: builder threads past the context cap, read from this machine's T3.
  let contextFindings: TickFinding[] = [];
  try {
    contextFindings = builderContextFindings(rows, readContext, ROLE_CONTEXT_END_TOKENS);
  } catch (e) {
    result.conflict_warnings.push(`builder context: ${e instanceof Error ? e.message : String(e)}`);
  }
  // OS-259: a builder paused for a conflict is quiet by design, so it is not reported stale while it waits.
  let paused = new Set<string>();
  try {
    if (source) {
      const open = openYields(await backend.inbox.list(team, CONFLICT_ROLE, true));
      paused = new Set(rows.filter((r) => open.has(r.id)).map((r) => r.ticket_ref));
    }
  } catch (e) {
    result.conflict_warnings.push(`conflicts: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!nightUntil) {
    try {
      result.written.push(...(await backend.dependencyReleases(team)).written);
    } catch (e) {
      result.error = `dependency releases: ${oneLine(e)}`;
    }
  }
  const findings = (await backend.findings(team, dispatchUsage())).filter((f) => !(f.kind === "stale-builder" && paused.has(f.ref)));
  for (const f of [...findings, ...contextFindings]) {
    if (f.kind === "stale-builder") {
      const id = await backend.staleBuilder(team, { ref: f.ref, stamp: f.stamp });
      if (id !== null) result.written.push({ id, kind: f.kind, ref: f.ref });
      continue;
    }
    const { message, created } = await backend.inbox.send({
      team,
      role: TICK_ROLE,
      from: TICK_FROM,
      kind: "message",
      ref: f.ref,
      body: f.body,
      clientKey: tickClientKey(team, f),
    });
    if (created) result.written.push({ id: message.id, kind: f.kind, ref: f.ref });
  }
  // The conflict check is best-effort: whatever fails in it (git, the rows, the inbox) warns and never keeps the
  // architect's findings from being delivered. Under the night lock it writes, pauses and resumes nothing (OS-259).
  try {
    if (source && !nightUntil) await tickConflicts(backend, result, source, rows, seam);
  } catch (e) {
    result.conflict_warnings.push(`conflicts: ${e instanceof Error ? e.message : String(e)}`);
  }
  // A planned next step is written before the unread count, so its message counts and is delivered below.
  if (!nightUntil) result.steps = await tickSteps(backend, team, seam, now, result.conflict_warnings);
  result.unread = (await backend.inbox.list(team, TICK_ROLE, false)).length;
  result.sentinel_unread = (await backend.inbox.list(team, CONFLICT_ROLE, false)).length;
  result.muse_unread = (await backend.inbox.list(team, MUSE_ROLE, false)).length;
  result.night_lock_until = nightUntil;
  if (result.unread + result.sentinel_unread + result.muse_unread === 0 || result.night_lock_until) return;
  // With no team home, a run opens in the team's checkout, not the job's cwd (a timer runs from $HOME).
  const role: RoleBackend = { ...backend.role, team: { ...backend.role.team, cwdRepo: async () => checkout } };
  if (result.unread > 0 && !await pendingHandoff(role, team)) result.delivery = await deliverToRole(role, backend.inbox, seam, team, TICK_ROLE);
  // OS-48: the sentinel's unread messages (a conflict, a held handoff) are delivered as the architect's are; this
  // starts a sentinel when the team has none (OS-181).
  if (result.sentinel_unread > 0) result.sentinel_delivery = await deliverToRole(role, backend.inbox, seam, team, CONFLICT_ROLE);
  // OS-311: a muse receives only what was sent to it (a scheduled prompt); it is delivered to its bound thread.
  if (result.muse_unread > 0) result.muse_delivery = await deliverToRole(role, backend.inbox, seam, team, MUSE_ROLE);
  await markStepsSent(backend, result);
}

/** The schedule pass's claim: its summary so far and the commands this machine is to run. */
interface ScheduleClaim {
  summary: ScheduleTickSummary;
  claimed: ClaimedCommand[];
}

/**
 * The claim half of the schedule pass, before the teams: the server, or the store, fires the due role jobs into
 * their inboxes, so this tick delivers them, and hands back this host's command jobs. A failure is the summary's error;
 * it never throws, so the teams' pass always runs.
 */
async function claimSchedules(schedules: ScheduleBackend, deps: ScheduleDeps = {}): Promise<ScheduleClaim> {
  const host = deps.host ?? hostname();
  const nightLocked = deps.nightLocked ?? nightLockedUntil() !== null;
  const summary: ScheduleTickSummary = { host, night_locked: nightLocked, fired: [], skipped: [], deferred: [], failed: [], reaped: [], commands: [], error: null };
  let claim: ScheduleTickResult;
  try {
    claim = await schedules.tick({ host, night_locked: nightLocked });
  } catch (err) {
    summary.error = oneLine(err);
    return { summary, claimed: [] };
  }
  summary.fired = claim.fired;
  summary.skipped = claim.skipped;
  summary.deferred = claim.deferred;
  summary.failed = claim.failed;
  summary.reaped = claim.reaped ?? []; // a server from before the reaper sends none
  return { summary, claimed: claim.commands };
}

/**
 * The run half, after the teams: every claimed command at once, each stopped at its own timeout, so the pass takes
 * one command's time at most. Each outcome is recorded on its run; a command that throws or a finish that fails is on
 * the summary, never thrown.
 */
async function runClaimedCommands(schedules: ScheduleBackend, claim: ScheduleClaim, deps: ScheduleDeps = {}): Promise<ScheduleTickSummary> {
  const run = deps.runCommand ?? ((job: ClaimedCommand) => runClaimedCommand(job));
  claim.summary.commands = await Promise.all(
    claim.claimed.map(async (job) => {
      let outcome: CommandOutcome;
      try {
        outcome = await run(job);
      } catch (err) {
        outcome = { status: "failed", exit_code: null, output_tail: `could not run: ${oneLine(err)}` };
      }
      let finishError: string | null = null;
      try {
        await schedules.finish(job.run_id, outcome);
      } catch (err) {
        finishError = oneLine(err);
      }
      return { ...job, ...outcome, finish_error: finishError };
    }),
  );
  return claim.summary;
}

/** Both halves with nothing between them: claim, then run this host's commands. */
export async function tickSchedules(schedules: ScheduleBackend, deps: ScheduleDeps = {}): Promise<ScheduleTickSummary> {
  return runClaimedCommands(schedules, await claimSchedules(schedules, deps), deps);
}

/** The schedule pass as lines: one per job it touched, none when nothing was due. Pure. */
export function renderSchedules(s: ScheduleTickSummary): string[] {
  const lines: string[] = [];
  if (s.error) return lines;
  for (const f of s.fired) lines.push(`role tick schedule: fired ${f.name} -> ${f.team} ${f.role} (message #${f.message_id}, run ${f.run_id})`);
  lines.push(...renderCommands(s));
  for (const k of s.skipped) lines.push(`role tick schedule: skipped ${k.name} ${k.reason === "no-build" ? "with no build in flight" : "for good night"}; next ${k.next_run_at ?? "none"}`);
  for (const d of s.deferred) {
    lines.push(
      d.reason === "moving"
        ? `role tick schedule: held ${d.name}: its team is moving to another server; it runs once the move ends`
        : `role tick schedule: held ${d.name} for good night; it runs after the lock`,
    );
  }
  for (const f of s.failed) lines.push(`role tick schedule: ${f.name} failed: ${f.error}`);
  for (const r of s.reaped) lines.push(`role tick schedule: ${r.name} run ${r.run_id} from ${r.started_at} never finished; marked failed`);
  return lines;
}

/** The commands this machine ran, one line each. Pure. */
function renderCommands(s: ScheduleTickSummary): string[] {
  return s.commands.map((c) => `role tick schedule: ran ${c.name} on ${s.host}: ${c.status} (${c.exit_code === null ? "no exit code" : `exit ${c.exit_code}`}, run ${c.run_id})`);
}

function renderTeam(r: TickTeamResult): string[] {
  if (r.skipped) return [`skip ${r.team}: ${r.skipped}`];
  const lines = r.written.map((w) => `role tick ${r.team}: wrote #${w.id} ${w.kind} ${w.ref}`);
  for (const c of [...r.conflicts, ...r.resumed]) lines.push(`role tick ${r.team}: wrote #${c.id} ${c.line}`);
  for (const w of r.steps) lines.push(`role tick ${r.team}: wrote #${w.message_id} ${w.role} next steps ${w.step_ids.map((id) => `#${id}`).join(", ")}`);
  if (r.error) return [...lines, ...r.ended.flatMap((e) => renderEndResult(r.team, e))];
  const unread = r.unread + r.sentinel_unread + r.muse_unread;
  if (unread === 0) lines.push(`role tick ${r.team}: nothing new`);
  else if (r.night_lock_until) lines.push(`role tick ${r.team}: good night until ${r.night_lock_until}; ${unread} unread kept, nothing started or sent`);
  if (r.delivery) lines.push(`role tick ${r.team} ${TICK_ROLE}: ${renderDelivery(r.delivery)}`);
  if (r.sentinel_delivery) lines.push(`role tick ${r.team} ${CONFLICT_ROLE}: ${renderDelivery(r.sentinel_delivery)}`);
  if (r.muse_delivery) lines.push(`role tick ${r.team} ${MUSE_ROLE}: ${renderDelivery(r.muse_delivery)}`);
  for (const e of r.ended) lines.push(...renderEndResult(r.team, e));
  return lines;
}

/** `ob role tick`: one pass over the named teams, else every team with a checkout here. A failed team exits 1. */
export async function runRoleTick(
  ctx: TickCtx,
  backend: TickBackend,
  seam: () => Promise<T3Seam>,
  endDeps: Omit<EndPassDeps, "nightLocked"> = {},
  scheduleDeps: ScheduleDeps = {},
): Promise<void> {
  const named = teamNames(ctx.flags.team);
  // The good-night lock, read once for the whole tick: the schedules, every team's delivery and the end pass.
  const nightUntil = await tickNightUntil(backend.night, warn);
  // The scheduled jobs are claimed first, so a role job fired now is delivered by this same pass; the command
  // jobs claimed for this host run after the teams, so a slow one never holds up a delivery.
  const scheduleOpts = { ...scheduleDeps, nightLocked: nightUntil !== null };
  const claim = backend.schedules ? await claimSchedules(backend.schedules, scheduleOpts) : null;
  if (claim) {
    if (ctx.mode === "human" || ctx.mode === "table") for (const line of renderSchedules(claim.summary)) print(line);
    if (claim.summary.error) {
      warn(`role tick schedule: ${claim.summary.error}`);
      ctx.exit = 1; // a claim that failed is the tick failing; the teams still run
    }
  }
  const results: TickTeamResult[] = [];
  let schedules: ScheduleTickSummary | null = null;
  // The commands claimed above run even when the team pass throws: a claimed run left behind is lost until the reaper.
  try {
    const views = await backend.teams();
    const checkouts = await backend.checkouts();
    for (const name of named ?? views.map((v) => v.name)) {
      const view = views.find((v) => v.name === name);
      const r: TickTeamResult = {
        team: name,
        skipped: null,
        written: [],
        conflicts: [],
        resumed: [],
        conflict_warnings: [],
        unread: 0,
        night_lock_until: null,
        delivery: null,
        sentinel_unread: 0,
        sentinel_delivery: null,
        muse_unread: 0,
        muse_delivery: null,
        steps: [],
        ended: [],
        error: null,
      };
      const checkout = view ? teamCheckout(view, checkouts) : null;
      if (!view) r.error = `no team '${name}' (see \`ob t3 team list\`)`;
      else if (!checkout) r.skipped = "no checkout here";
      else {
        const role = { ...backend.role, team: { ...backend.role.team, cwdRepo: async () => checkout } };
        try {
          const recovery = !nightUntil && await reconcileHandoff(role, name, seam, endDeps.now);
          if (recovery) r.ended.push({ role: "architect", run_id: recovery.id, thread_id: null, result: "recovery", reason: "recovery", end_reason: "context", note_lines: null, context_tokens: null, context_unknown: false, handoff: recovery.handoff });
          await tickTeam(backend, r, checkout, seam, endDeps.contextTokens ?? ((id) => contextTokens(id)), nightUntil, endDeps.now);
        } catch (err) {
          r.error = [r.error, oneLine(err)].filter(Boolean).join("; ");
        }
        // The end pass runs on every tick, whatever delivery did; the night lock is when ending runs matters most.
        try {
          const d = r.delivery;
          const justDelivered = new Set([d, r.sentinel_delivery, r.muse_delivery].flatMap((x) => (x && (x.kind === "queued" || x.kind === "started") ? [x.run.id] : [])));
          for (const e of r.ended) if (e.handoff?.successorRunId) justDelivered.add(e.handoff.successorRunId);
          r.ended.push(...await endPass(role, backend.inbox, seam, name, { ...endDeps, nightLocked: nightUntil !== null, justDelivered }));
        } catch (err) {
          r.error = [r.error, `end pass: ${oneLine(err)}`].filter(Boolean).join("; ");
        }
      }
      results.push(r);
      if (ctx.mode === "human" || ctx.mode === "table") for (const line of renderTeam(r)) print(line);
      for (const w of r.conflict_warnings) warn(`role tick ${name}: ${w}`); // a git failure warns; it never fails the tick
      if (r.error) {
        warn(`role tick ${name}: ${r.error}`);
        ctx.exit = 1;
      }
      if (r.ended.some((e) => e.result === "error" || e.handoff?.failure)) ctx.exit = 1;
      for (const d of [r.delivery, r.sentinel_delivery, r.muse_delivery]) {
        if (d?.kind === "started" && d.auto_settle_warning) {
          warn(d.auto_settle_warning);
          ctx.exit = 1;
        }
      }
    }
  } finally {
    if (claim && backend.schedules) schedules = await runClaimedCommands(backend.schedules, claim, scheduleOpts);
  }
  if (schedules) {
    if (ctx.mode === "human" || ctx.mode === "table") for (const line of renderCommands(schedules)) print(line);
    for (const c of schedules.commands) if (c.finish_error) warn(`role tick schedule: ${c.name} ran but its run ${c.run_id} was not recorded: ${c.finish_error}`);
    // A record that failed is the tick failing; a command's own exit is its run's.
    if (schedules.commands.some((c) => c.finish_error)) ctx.exit = 1;
  }
  // OS-311: the JSON is the teams and the schedule pass ({teams, schedules}); schedules is null with no schedule backend.
  if (ctx.mode === "json") print(JSON.stringify({ teams: results, schedules }, null, 2));
}
