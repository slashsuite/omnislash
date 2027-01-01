import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { receiptStore, snoozeBuilder } from "./builder-snooze.ts";
import { t3BaseUrl, isT3ThreadStatus, T3_LIVE_STATUSES, T3Error, type T3Project, type T3Thread, type T3ThreadRead, type T3ThreadSummary } from "./client.ts";
import { canonicalPath, readThreadHeader, type T3Seam } from "./dispatch.ts";
import { UsageError } from "../errors.ts";
import type { T3AgentRow, T3SpinoffRow } from "./read.ts";
import { teamRoleOf } from "../team.ts";
import { IN_FLIGHT, spinoffStatusWord } from "../../../../platform/cli-coord/src/spinoff-vocab.ts";
import { ticketLeaseKey } from "../../../../platform/cli-coord/src/lease.ts";
import { isObRepo, legRef, refKey } from "../../../../platform/cli-coord/src/clean-repo.ts";

// -----------------------------------------------------------------------------
// `ob t3 settle-sweep [--dry-run]` (OS-288): settle every unsettled T3 thread whose work is over, in every T3
// project. The close settles a builder's thread when its ticket lands, but that settle does not always take, and a
// thread Jacobus opened by hand is never settled by anything. The 30-minute `settle-sweep` client job runs this.
//
// A thread is settled only when no rule keeps it. The rules, cheapest first:
//   role      a thread recorded on an architect-*, sentinel-* or muse-* agent row (expired rows included), an open
//             role run's thread, or one titled as a team role thread (`… · architect`): T3 gives no pinned flag
//   row       a spinoff row for the thread that is still in flight (queued, launching, building, handed-off), or
//             any in-flight row whose worktree is the thread's
//   lease     a live `ticket:<ref>` lease (`ticket:<ref>-b` for a trial's leg b) held by the thread's builder, or
//             any live ticket lease held by an agent row registered on the thread, or a live `worktree:` lease on
//             the thread's worktree, or a live ticket lease held by an agent or spinoff row in that worktree
//   run       a run in progress, in any live status (preparing, queued, starting, running), or a status T3 names
//             that ob does not know
//   pending   a pending question or approval, or a run waiting on the human
//   queue     messages queued for the thread (delivering them would unsettle it again), or a queue not read whole
//   recent    a message Jacobus wrote in the last 30 minutes, or one of his whose time T3 does not give
//   parent    a subagent with any ancestor kept, listed or not: a subagent's run is its parent's
// An archived thread is skipped. A settle is asked once: a refusal is re-read, never waited out.
// -----------------------------------------------------------------------------

/** How long after Jacobus's last message a thread stays unsettled. */
const SETTLE_SWEEP_QUIET_MS = 30 * 60_000;

/** T3 pages a project's thread list, and a thread's messages, at most this many at a time. */
const PAGE = 100;

type SweepRule = "role" | "row" | "lease" | "run" | "pending" | "queue" | "recent" | "parent";

type SweepAction = "would-snooze" | "snoozed" | "renewed" | "settled" | "would-settle" | "kept" | "failed";

interface SweepRow {
  threadId: string;
  title: string;
  project: string;
  action: SweepAction;
  snoozedUntil?: string;
  /** The rule that kept the thread; null when it was settled (or would be), or failed. */
  rule: SweepRule | null;
  /** Why it was settled or kept, or how it failed. */
  reason: string;
}

export interface SweepReport {
  dryRun: boolean;
  at: string;
  rows: SweepRow[];
  settled: number;
  wouldSettle: number;
  wouldSnooze: number;
  snoozed: number;
  renewed: number;
  kept: number;
  failed: number;
}

/** A lease as the sweep reads it: `ob lease status`'s row. */
interface SweepLease {
  resource: string;
  holder: string | null;
  expired: boolean;
}

/** The ob rows the keep rules read. */
export interface SweepRows {
  // t3_run_id on both callers is the launch stamp, not the current continuation.
  spinoffs: (T3SpinoffRow & { repo?: string; launcher?: string | null; t3_host?: string | null })[];
  agents: T3AgentRow[];
  leases: SweepLease[];
  /** The thread ids of every open `role_run` row, in every team: a role run's thread even when its seat row was not pointed at it. */
  roleThreads: string[];
}

/** `ob t3 settle-sweep` takes no arguments: a stray word (`dry-run` without its dashes) must not run a live sweep. */
export function refuseSweepArgs(args: string[]): void {
  if (args.length > 1) throw new UsageError(`t3 settle-sweep takes no arguments (use --dry-run), got: ${args.slice(1).join(" ")}`);
}

/** A team role thread's title (`teamThreadTitle`): `<icon> <name> · <role>`. */
const ROLE_TITLE = / · (architect|sentinel|muse)\s*$/;

/** The role a team thread's title names, or null. Pure. */
export function titledRole(title: string): string | null {
  return ROLE_TITLE.exec(title)?.[1] ?? null;
}

type Keep = { rule: SweepRule; reason: string };

/** The keep rule that needs no T3 read: a role thread, a live spinoff row, a live ticket lease. Pure. */
function rowRuleFor(threadId: string, title: string, rows: SweepRows): Keep | null {
  for (const a of rows.agents) {
    if (a.session_id === threadId && teamRoleOf(a.id)) return { rule: "role", reason: `role thread (${a.id})` };
  }
  if (rows.roleThreads.includes(threadId)) return { rule: "role", reason: "an open role run's thread" };
  const titled = titledRole(title);
  if (titled) return { rule: "role", reason: `titled as a team ${titled} thread` };
  const mine = rows.spinoffs.filter((s) => s.t3_thread_id === threadId);
  for (const s of mine) {
    if (IN_FLIGHT.has(s.status)) return { rule: "row", reason: `spinoff #${s.id} ${s.ticket_ref} is ${spinoffStatusWord(s.status)}` };
  }
  const live = (key: (resource: string) => boolean, holders: Set<string>) =>
    rows.leases.find((l) => key(l.resource) && !l.expired && l.holder !== null && holders.has(l.holder));
  for (const s of mine) {
    // As the launch takes it (`spinoffLeaseKeys`, `builderIdOf`): leg b's key and id carry `-b`, and a clean-repo
    // builder with no agent id holds it under its ref, an ob-repo one under its branch.
    const ref = legRef(s.ticket_ref, s.trial_leg);
    const key = ticketLeaseKey(ref);
    const hold = live((r) => r === key, new Set([s.agent_id, s.branch, refKey(ref)].filter((h): h is string => !!h)));
    if (hold) return { rule: "lease", reason: `${hold.resource} is still leased to ${hold.holder}` };
  }
  // A builder registered by hand on this thread, with no spinoff row: any live ticket lease it holds.
  for (const a of rows.agents) {
    if (a.session_id !== threadId) continue;
    const hold = live((r) => r.startsWith("ticket:"), new Set([a.id]));
    if (hold) return { rule: "lease", reason: `${hold.resource} is still leased to ${hold.holder}` };
  }
  return null;
}

/**
 * The keep rules the thread's worktree gives: an in-flight spinoff row in it (stamped with this thread, another one,
 * or none), a live `worktree:` lease on it, or a live ticket lease held by an agent or spinoff row in it. Pure.
 */
function worktreeRuleFor(worktreePath: string | null | undefined, rows: SweepRows): Keep | null {
  if (!worktreePath) return null;
  const at = canonicalPath(worktreePath);
  const here = (p: string | null | undefined) => !!p && canonicalPath(p) === at;
  const s = rows.spinoffs.find((r) => IN_FLIGHT.has(r.status) && here(r.worktree));
  if (s) return { rule: "row", reason: `spinoff #${s.id} ${s.ticket_ref} is ${spinoffStatusWord(s.status)} in this worktree` };
  const wt = rows.leases.find((l) => !l.expired && l.resource.startsWith("worktree:") && here(l.resource.slice("worktree:".length)));
  if (wt) return { rule: "lease", reason: `${wt.resource} is still leased to ${wt.holder ?? "someone"}` };
  // Start from the few live ticket leases, and resolve only the paths of the rows that hold one.
  const t = rows.leases.find((l) => {
    const h = l.holder;
    if (l.expired || h === null || !l.resource.startsWith("ticket:")) return false;
    if (rows.agents.some((a) => a.id === h && here(a.worktree))) return true;
    return rows.spinoffs.some((r) => (r.agent_id === h || r.branch === h || refKey(legRef(r.ticket_ref, r.trial_leg)) === h) && here(r.worktree));
  });
  return t ? { rule: "lease", reason: `${t.resource} is still leased to ${t.holder} in this worktree` } : null;
}

// The exception belongs only to this sweep. Neither worktree cleanup nor descendants
// should ever see a snoozed builder as free.
function linkedBranch(path: string, branch: string): boolean {
  const dot = join(path, ".git");
  const match = /^gitdir: (.+)$/.exec(readFileSync(dot, "utf8").trim());
  if (!match) return false;
  const git = realpathSync(resolve(path, match[1]!));
  return realpathSync(resolve(git, readFileSync(join(git, "gitdir"), "utf8").trim())) === realpathSync(dot)
    && readFileSync(join(git, "HEAD"), "utf8").trim() === "ref: refs/heads/" + branch;
}

function retained(s: SweepRows["spinoffs"][number], rows: SweepRows) {
  if (IN_FLIGHT.has(s.status)) return true;
  if (s.status !== "merged") return false;
  const ref = legRef(s.ticket_ref, s.trial_leg);
  const key = ticketLeaseKey(ref);
  const owner = s.agent_id ?? (isObRepo(s.repo) ? s.branch : refKey(ref));
  return rows.leases.some(l => (!l.expired || l.holder === owner) && (l.resource === key ||
    (l.resource.startsWith("worktree:") && canonicalPath(l.resource.slice(9)) === canonicalPath(s.worktree))));
}

function inspector(rows: SweepRows, listings: Parameters<typeof snoozeBuilder>[0]["listings"], protectedIds: Set<string>, verdicts: Map<string, Verdict>) {
  return (h: T3Thread, ancestor: boolean): string | null => {
    const byRow = rowRuleFor(h.threadId, h.title, rows);
    const byPath = worktreeRuleFor(h.worktreePath, rows);
    if (ancestor) {
      const verdict = verdicts.get(h.threadId);
      // The ordinary parent may have been settled earlier in this sweep.
      if (h.settled && verdict?.kind !== "settle") return null;
      return byRow || byPath || protectedIds.has(h.threadId) || verdict?.kind === "kept" || verdict?.kind === "failed" ? null : h.threadId;
    }
    if (byRow?.rule === "role" || listings.some(({ thread }) => !thread.title || titledRole(thread.title)
      || (thread.parentThreadId !== undefined && thread.parentThreadId !== h.parentThreadId)
      || (thread.latestRunId != null && thread.latestRunId !== h.latestRunId)
      || (thread.projectId != null && thread.projectId !== h.projectId))) return null;
    const mine = rows.spinoffs.filter(s => s.t3_thread_id === h.threadId);
    const s = mine[0];
    if (mine.length !== 1 || !s || !["launched", "ready-for-gate", "merged"].includes(s.status)
      || !retained(s, rows) || (s.t3_host != null && s.t3_host !== t3BaseUrl()) || (s.launcher != null && s.launcher !== "t3")
      || !s.ticket_ref || !s.branch || h.branch !== s.branch || !h.worktreePath || !s.worktree) return null;
    const at = realpathSync(s.worktree);
    const here = (path: string | null) => !!path && canonicalPath(path) === at;
    if (!here(h.worktreePath) || !linkedBranch(at, s.branch)) return null;
    const ref = legRef(s.ticket_ref, s.trial_leg);
    const key = ticketLeaseKey(ref);
    const normalized = refKey(ref);
    const owner = s.repo ? (isObRepo(s.repo) ? s.branch : normalized) : s.agent_id ?? normalized;
    if (!key || !owner || teamRoleOf(owner) || (s.agent_id && s.agent_id !== owner)
      || (owner !== normalized && owner !== s.branch)) return null;
    const aliases = new Set([normalized, s.branch, owner]);
    if (rows.spinoffs.some(r => r !== s && (here(r.worktree) || r.agent_id === owner
      || (IN_FLIGHT.has(r.status) && (r.branch === owner || refKey(legRef(r.ticket_ref, r.trial_leg)) === owner))))) return null;
    const agents = rows.agents.filter(a => aliases.has(a.id) || a.session_id === h.threadId || here(a.worktree));
    const a = agents[0];
    if (agents.length !== 1 || !a || a.id !== owner || a.session_id !== h.threadId || a.launcher !== "t3"
      || !here(a.worktree) || a.branch !== s.branch || !a.ticket || refKey(a.ticket) !== normalized) return null;
    const seen = new Set<string>();
    for (const l of rows.leases) {
      const worktree = l.resource.startsWith("worktree:");
      if (!worktree && !l.resource.startsWith("ticket:")) continue;
      const own = worktree ? here(l.resource.slice(9)) : l.resource === key;
      if (!own && (!l.holder || !aliases.has(l.holder))) continue;
      if (!own || l.holder !== owner || seen.has(worktree ? "path" : "ticket")) return null;
      seen.add(worktree ? "path" : "ticket");
    }
    return JSON.stringify([s.id, owner, at, s.branch, ref, h.projectId]);
  };
}

/** The keep rule a thread's own header gives: a live run in any state, a pending request. Pure. */
export function headerRuleFor(thread: Pick<T3Thread, "activeRunId" | "status" | "pendingRequestCount">): Keep | null {
  // A status ob does not know may be a live one it has not learned yet: keep the thread rather than guess.
  if (!isT3ThreadStatus(thread.status)) return { rule: "run", reason: `its status ${JSON.stringify(thread.status)} is not one ob knows` };
  if (thread.status === "waiting") return { rule: "pending", reason: "its run is waiting on you" };
  if (thread.activeRunId || (T3_LIVE_STATUSES as readonly string[]).includes(thread.status)) return { rule: "run", reason: `a run is in progress (${thread.status})` };
  const pending = thread.pendingRequestCount ?? 0;
  if (pending > 0) return { rule: "pending", reason: `${pending} pending request${pending === 1 ? "" : "s"}` };
  return null;
}

/** How many positions back the first tail window of the messages view reaches. */
const TAIL_SPAN = 300;

/** What the messages view says of Jacobus's messages: the newest one's time, and whether one had no readable time. */
interface UserMessages {
  last: number | null;
  undated: boolean;
}

/**
 * Did Jacobus write in the thread since `cutoff` (`createdBy: "user"` in the messages view)? A read from the first
 * item times out on a thread of thousands of items (OB-2192), so it reads a tail window of the last `span` positions
 * and widens it only while the window's first message is still newer than the cutoff and no recent message of his
 * was found: items are in order, so nothing before an older message can be newer. A message of his with no readable
 * time counts as recent (`undated`), so the sweep fails closed.
 */
async function lastUserMessageAt(seam: T3Seam, threadId: string, itemCount: number | undefined, cutoff: number): Promise<UserMessages> {
  for (let span = TAIL_SPAN; ; span *= 4) {
    const from = itemCount === undefined ? undefined : itemCount - span;
    const start = from !== undefined && from > 0 ? from : undefined;
    const { first, ...seen } = await userMessagesFrom(seam, threadId, start);
    if (seen.undated || (seen.last !== null && seen.last >= cutoff)) return seen;
    if (start === undefined || (first !== null && first < cutoff)) return seen;
  }
}

/** Jacobus's messages, and the first message's time, from `start` (exclusive) to the end, paged until T3 says no more. */
async function userMessagesFrom(seam: T3Seam, threadId: string, start: number | undefined): Promise<UserMessages & { first: number | null }> {
  let last: number | null = null;
  let first: number | null = null;
  let undated = false;
  let after = start;
  for (;;) {
    const page: T3ThreadRead = await seam.read(threadId, { view: "messages", limit: PAGE, ...(after === undefined ? {} : { afterPosition: after }) });
    for (const item of page.items) {
      const at = Date.parse(item.updatedAt ?? "");
      if (first === null && !Number.isNaN(at)) first = at;
      if (item.createdBy !== "user") continue;
      if (Number.isNaN(at)) undated = true;
      else if (last === null || at > last) last = at;
    }
    if (!page.hasMore) return { last, undated, first };
    // A position that does not move forward would page for ever: stop by name, which fails the thread closed.
    if (!Number.isFinite(page.nextPosition) || (after !== undefined && page.nextPosition <= after)) throw new T3Error("refused", `t3_thread_read: thread ${threadId} returned position ${page.nextPosition} after ${after}`);
    after = page.nextPosition;
  }
}

type Listed = T3ThreadSummary & { project: string };

/** Every thread T3 lists in these projects, settled or not as `filter` says, subagents included, paged to the end. */
export async function listThreads(seam: T3Seam, projects: T3Project[], filter: { settled: boolean; statuses?: string[]; includeSubagents?: boolean }): Promise<Listed[]> {
  return listPages(seam, projects, filter);
}

async function listPages(seam: T3Seam, projects: T3Project[], filter: Parameters<typeof listThreads>[2], onPage?: (threads: T3ThreadSummary[]) => void) {
  const out: Listed[] = [];
  // A thread on two pages (the list moved under the read) is judged, and settled, once.
  const seen = new Set<string>();
  for (const p of projects) {
    let cursor: number | undefined;
    for (;;) {
      const page = await seam.list({ projectId: p.id, ...filter, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
      onPage?.(page.threads);
      for (const t of page.threads) {
        // T3 filters already. A summary with no `settled` field counts on both lists, so no reader loses the thread.
        if (t.settled === !filter.settled || seen.has(t.threadId)) continue;
        seen.add(t.threadId);
        out.push({ ...t, projectId: t.projectId ?? p.id, project: p.title });
      }
      if (page.nextCursor === null || page.nextCursor === undefined || page.threads.length === 0) break;
      if (!Number.isFinite(page.nextCursor) || (cursor !== undefined && page.nextCursor <= cursor)) {
        throw new T3Error("refused", `t3_thread_list: project ${p.title} returned cursor ${page.nextCursor} after ${cursor}, so its list cannot be read to the end`);
      }
      cursor = page.nextCursor;
    }
  }
  return out;
}

function minutesAgo(nowMs: number, at: number): string {
  const m = Math.max(0, Math.round((nowMs - at) / 60_000));
  return `${m} min ago`;
}

/** One thread's verdict before anything is settled: kept by a rule, settleable with a reason, or failed. */
type Verdict = { kind: "kept"; keep: Keep } | { kind: "settle"; why: string } | { kind: "failed"; reason: string } | { kind: "gone" };

/** What judge needs of a thread: a listed one, or an ancestor read only by its id. */
type Judged = Pick<Listed, "threadId" | "title" | "snoozed" | "snoozedUntil"> & { parentThreadId?: string | null; updatedAt?: string };

/**
 * Every keep rule for one thread, reading T3 only as far as it must. Records the thread's parent in `parents` once
 * its header is read (the header's word over the list's), so the parent rule can walk the chain.
 */
async function judge(seam: T3Seam, t: Judged, rows: SweepRows, nowMs: number, cutoff: number, parents: Map<string, string | null>, builder: boolean): Promise<Verdict> {
  const byRow = rowRuleFor(t.threadId, t.title, rows);
  if (byRow) return { kind: "kept", keep: byRow };
  try {
    const head = await readThreadHeader(seam, t.threadId);
    parents.set(t.threadId, head.parentThreadId ?? t.parentThreadId ?? null);
    // Settled since the list, or archived: T3 refuses to settle an archived thread, and it is out of the way already.
    if (head.settled || head.archived) return { kind: "gone" };
    if (builder && head.snoozed === true) return { kind: "kept", keep: { rule: "row", reason: "snoozed builder" } };
    const title = head.title ?? t.title;
    const byTitle = title === t.title ? null : rowRuleFor(t.threadId, title, rows);
    const byHead = byTitle ?? worktreeRuleFor(head.worktreePath, rows) ?? headerRuleFor(head);
    if (byHead) return { kind: "kept", keep: byHead };
    const queue = await seam.queue(t.threadId);
    if (queue.items.length > 0) return { kind: "kept", keep: { rule: "queue", reason: `${queue.items.length} queued message${queue.items.length === 1 ? "" : "s"}` } };
    if (!queue.complete) return { kind: "kept", keep: { rule: "queue", reason: "its queue could not be read to the end" } };
    // A thread not touched since the cutoff cannot hold a newer message, so its messages are not read.
    const touched = Date.parse(head.updatedAt ?? t.updatedAt ?? "");
    if (Number.isNaN(touched) || touched >= cutoff) {
      const seen = await lastUserMessageAt(seam, t.threadId, head.itemCount, cutoff);
      if (seen.undated) return { kind: "kept", keep: { rule: "recent", reason: "you wrote a message whose time T3 does not give" } };
      if (seen.last !== null && seen.last >= cutoff) return { kind: "kept", keep: { rule: "recent", reason: `you wrote ${minutesAgo(nowMs, seen.last)}` } };
    }
    const owned = rows.spinoffs.find((s) => s.t3_thread_id === t.threadId);
    return { kind: "settle", why: owned ? `idle; spinoff #${owned.id} ${owned.ticket_ref} is ${spinoffStatusWord(owned.status)}` : "idle; no ob row" };
  } catch (err) {
    if (!(err instanceof T3Error)) throw err;
    return { kind: "failed", reason: `could not read: ${err.message}` };
  }
}

/** How many ancestors `parents` knows for a thread, stopping where the chain loops. Pure. */
function depthOf(id: string, parents: Map<string, string | null>): number {
  const seen = new Set([id]);
  for (let cur = parents.get(id) ?? null; cur && !seen.has(cur); cur = parents.get(cur) ?? null) seen.add(cur);
  return seen.size - 1;
}

/**
 * A subagent's run is its parent's: T3 shows a working subagent as idle with no run of its own. So a thread is kept
 * while any ancestor is kept or could not be read. An ancestor off the unsettled list is judged by every rule, its
 * verdict cached, and its own parent walked; it never becomes a row and is never settled. A parent chain that loops
 * keeps the thread. The walk reads the chain to its root whatever order the list gave, so a grandchild listed before
 * its parent is judged by the same ancestors.
 */
async function ancestorKeep(
  id: string,
  verdicts: Map<string, Verdict>,
  parents: Map<string, string | null>,
  judgeOffList: (id: string) => Promise<Verdict>,
): Promise<Keep | null> {
  const seen = new Set([id]);
  let cur = parents.get(id) ?? null;
  for (let depth = 0; cur; depth += 1) {
    if (seen.has(cur)) return { rule: "parent", reason: `its parent chain loops at ${cur}` };
    seen.add(cur);
    let v = verdicts.get(cur);
    if (!v) {
      v = await judgeOffList(cur);
      verdicts.set(cur, v);
    }
    const who = depth === 0 ? `its parent ${cur}` : `its ancestor ${cur}`;
    if (v.kind === "kept") return { rule: "parent", reason: `${who} is kept (${v.keep.rule})` };
    if (v.kind === "failed") return { rule: "parent", reason: `${who} could not be read` };
    cur = parents.get(cur) ?? null;
  }
  return null;
}

/**
 * Walk every unsettled thread, keep the ones a rule names, and settle the rest (or, on a dry run, say it would).
 * Every thread is judged first, then subagents are judged against their whole ancestry, then the rest are settled
 * parents first: a parent whose settle is refused keeps its subagents, which are checked again just before theirs.
 * An unreachable T3 throws before any settle. One thread that cannot be read or settled is a `failed` row and the
 * sweep goes on. A settle is asked once and never waits out a run: T3 refuses to settle a thread with a live run,
 * so a run that started after the checks keeps the thread, which is re-read to say why.
 */
export async function settleSweep(opts: { seam: T3Seam; rows: SweepRows; refresh?: () => Promise<SweepRows>; dryRun?: boolean; nowMs?: number; receiptRoot?: string; timeoutMs?: number }): Promise<SweepReport> {
  const { seam, rows } = opts;
  const dryRun = opts.dryRun === true;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - SETTLE_SWEEP_QUIET_MS;
  const projects = (await seam.projects()).filter((p) => !p.deletedAt);
  const store = seam.external ? await receiptStore(seam.external, opts.receiptRoot).catch(() => null) : null;
  const isBuilder = (id: string) => store?.tracked.has(id) || rows.spinoffs.some(s => s.t3_thread_id === id);
  // Keep every observation even when a moving list repeats a thread.
  const listings = new Map<string, Parameters<typeof snoozeBuilder>[0]["listings"]>();
  const threads: (Judged & { project: string })[] = await listPages(seam, projects, { settled: false }, page => {
    const at = opts.nowMs ?? Date.now();
    for (const t of page) {
      if (t.settled === true) continue;
      const evidence = listings.get(t.threadId) ?? [];
      evidence.push({ at, thread: { ...t } });
      listings.set(t.threadId, evidence);
    }
  }).catch(async error => {
    if (store && !dryRun) {
      for (const [id, evidence] of listings) {
        if (!isBuilder(id)) continue;
        await snoozeBuilder({ store, id, listings: evidence, dryRun, now: () => opts.nowMs ?? Date.now(), evidenceOnly: true });
      }
    }
    throw error;
  });
  const protectedIds = new Set<string>();
  const listedIds = new Set(threads.map(t => t.threadId));
  if (seam.external) {
    for (const s of rows.spinoffs) {
      if (s.t3_thread_id && (retained(s, rows) || store?.damaged(s.t3_thread_id))) protectedIds.add(s.t3_thread_id);
    }
  }
  for (const [id, receipt] of store?.tracked ?? []) {
    if (receipt.deadline > nowMs && (receipt.state === "reserved" || receipt.state === "confirmed" || !listedIds.has(id))) protectedIds.add(id);
    if (protectedIds.has(id) && !listedIds.has(id)) threads.push({ threadId: id, project: "T3", title: "tracked builder" });
  }
  const verdicts = new Map<string, Verdict>();
  const parents = new Map<string, string | null>();
  for (const t of threads) {
    parents.set(t.threadId, t.parentThreadId ?? null);
    if (listings.get(t.threadId)?.some(e => e.thread.snoozed) && isBuilder(t.threadId)) protectedIds.add(t.threadId);
    if (protectedIds.has(t.threadId)) {
      verdicts.set(t.threadId, { kind: "kept", keep: rowRuleFor(t.threadId, t.title, rows) ?? { rule: "row", reason: "protected builder" } });
    } else verdicts.set(t.threadId, await judge(seam, t, rows, nowMs, cutoff, parents, isBuilder(t.threadId)));
  }
  const judgeOffList = async (id: string): Promise<Verdict> => protectedIds.has(id)
    ? { kind: "kept", keep: { rule: "row", reason: "protected builder" } }
    : judge(seam, { threadId: id, title: "" }, rows, nowMs, cutoff, parents, isBuilder(id));
  const byAncestor = (id: string) => ancestorKeep(id, verdicts, parents, judgeOffList);
  // Every keep from an ancestor is found against the verdicts as judged, before any is rewritten.
  const inherited = new Map<string, Keep>();
  for (const t of threads) {
    if (verdicts.get(t.threadId)!.kind !== "settle") continue;
    const keep = await byAncestor(t.threadId);
    if (keep) inherited.set(t.threadId, keep);
  }
  for (const [id, keep] of inherited) verdicts.set(id, { kind: "kept", keep });

  // Roots first: a thread is settled only after every ancestor it shares the list with.
  const depth = (id: string) => depthOf(id, parents);
  const order = threads.filter((t) => verdicts.get(t.threadId)!.kind === "settle").sort((x, y) => depth(x.threadId) - depth(y.threadId));
  const outcome = new Map<string, Pick<SweepRow, "action" | "rule" | "reason" | "snoozedUntil"> | "gone">();
  for (const t of order) {
    const v = verdicts.get(t.threadId)!;
    if (v.kind !== "settle") continue;
    if (dryRun) {
      outcome.set(t.threadId, { action: "would-settle", rule: null, reason: v.why });
      continue;
    }
    const keep = await byAncestor(t.threadId);
    if (keep) {
      verdicts.set(t.threadId, { kind: "kept", keep });
      continue;
    }
    const done = await settleOnce(seam, t.threadId, v.why);
    outcome.set(t.threadId, done);
    if (done === "gone") verdicts.set(t.threadId, { kind: "gone" });
    else if (done.action === "kept") verdicts.set(t.threadId, { kind: "kept", keep: { rule: done.rule!, reason: done.reason } });
    else if (done.action === "failed") verdicts.set(t.threadId, { kind: "failed", reason: done.reason });
  }

  for (const t of threads) {
    if (!protectedIds.has(t.threadId)) continue;
    const refresh = opts.refresh;
    const original = verdicts.get(t.threadId);
    if (original?.kind !== "kept") continue;
    if (!store || !refresh) {
      original.keep.reason += ", snooze capability or receipts unavailable";
      continue;
    }
    const evidence = listings.get(t.threadId) ?? [];
    const inspect = (snapshot: SweepRows) => inspector(snapshot, evidence, protectedIds, verdicts);
    const result = await snoozeBuilder({
      store, id: t.threadId, dryRun, now: () => opts.nowMs ?? Date.now(),
      listings: evidence,
      inspect: inspect(rows),
      refresh: async () => inspect(await refresh()),
      ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    });
    outcome.set(t.threadId, result !== "gone" && result.action === "kept"
      ? { ...result, rule: original.keep.rule, reason: original.keep.reason + ", " + result.reason }
      : result);
  }

  const out: SweepRow[] = [];
  for (const t of threads) {
    const v = verdicts.get(t.threadId)!;
    const base = { threadId: t.threadId, title: t.title, project: t.project };
    const done = outcome.get(t.threadId);
    if (done === "gone" || v.kind === "gone") continue;
    if (done) out.push({ ...base, ...done });
    else if (v.kind === "kept") out.push({ ...base, action: "kept", rule: v.keep.rule, reason: v.keep.reason });
    else if (v.kind === "failed") out.push({ ...base, action: "failed", rule: null, reason: v.reason });
  }
  const count = (a: SweepAction) => out.filter((r) => r.action === a).length;
  return { dryRun, at: new Date(nowMs).toISOString(), rows: out, settled: count("settled"), wouldSettle: count("would-settle"), wouldSnooze: count("would-snooze"), snoozed: count("snoozed"), renewed: count("renewed"), kept: count("kept"), failed: count("failed") };
}

/**
 * Settle once. A refusal is re-read: a thread settled or archived since is gone (no row, as judge would say), a run
 * that started since the checks keeps the thread, and anything else fails it.
 */
async function settleOnce(seam: T3Seam, threadId: string, why: string): Promise<Pick<SweepRow, "action" | "rule" | "reason"> | "gone"> {
  try {
    await seam.settle(threadId);
    return { action: "settled", rule: null, reason: why };
  } catch (err) {
    const refused = (err as Error).message;
    try {
      const head = await readThreadHeader(seam, threadId);
      if (head.settled || head.archived) return "gone";
      const live = headerRuleFor(head);
      if (live) return { action: "kept", rule: live.rule, reason: `${live.reason}, started since the checks` };
    } catch {
      // The re-read failing leaves the refusal as the answer.
    }
    return { action: "failed", rule: null, reason: `settle refused: ${refused}` };
  }
}

const ACTION_WORD: Record<SweepAction, string> = { snoozed: "snoozed", renewed: "renewed", "would-snooze": "would snooze", settled: "settled", "would-settle": "would settle", kept: "kept", failed: "FAILED" };

/** The human report: a summary line, then one line per thread, the ones settled (or to be) first. Pure. */
export function renderSettleSweep(r: SweepReport): string {
  const head = r.dryRun
    ? `settle-sweep ${r.at} (dry run): ${r.wouldSettle} would settle, ${r.kept} kept, ${r.failed} failed`
    : `settle-sweep ${r.at}: ${r.settled} settled, ${r.kept} kept, ${r.failed} failed`;
  const order: SweepAction[] = ["settled", "would-settle", "snoozed", "renewed", "would-snooze", "failed", "kept"];
  const lines = [head + (r.dryRun ? `, ${r.wouldSnooze} would snooze` : `, ${r.snoozed} snoozed, ${r.renewed} renewed`)];
  for (const a of order) {
    for (const row of r.rows.filter((x) => x.action === a)) {
      const rule = row.rule ? `[${row.rule}] ` : "";
      lines.push(`  ${ACTION_WORD[a].padEnd(12)} ${row.project} · ${row.title}  ${row.threadId}  ${rule}${row.reason}${row.snoozedUntil ? " until " + row.snoozedUntil : ""}`);
    }
  }
  return lines.join("\n");
}
