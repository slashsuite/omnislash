import { isT3ThreadStatus, T3_LIVE_STATUSES, T3Error, type T3Project, type T3Thread, type T3ThreadSummary } from "./client.ts";
import { canonicalPath, readThreadHeader, type T3Seam } from "./dispatch.ts";
import { headerRuleFor, listThreads, titledRole } from "./settle-sweep.ts";

// Which T3 threads work in which folder, for `ob spinoff sweep`. The folder is on a thread's header only, so a header
// is read for every thread that could hold one: each unsettled thread, a settled one T3 lists as live (settled is
// organisational, a settled thread can still run), each role thread, and an idle subagent under a live thread,
// because T3 shows a working subagent as idle. A settled thread that finished can still have a question waiting, which
// only its header shows: `settledWaiting` reads those, once, when there is something to delete.

/** A thread and the folder it works in. */
export interface BoundThread {
  threadId: string;
  title: string;
  /** Canonical: its worktree, else its project's root. */
  path: string;
  settled: boolean;
  /** Why the folder must stay, or null for an idle thread. */
  hold: string | null;
}

/** The threads that could hold a folder, and every thread T3 listed on the way. */
export interface ThreadFacts {
  threads: BoundThread[];
  listed: T3ThreadSummary[];
}

/** How many headers are read at once. */
const HEADERS_AT_ONCE = 16;

/** Is `path` the folder `root`, or inside it? Both canonical. Pure. */
export function inside(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

function mayBeLive(status: string): boolean {
  return !isT3ThreadStatus(status) || T3_LIVE_STATUSES.includes(status);
}

/** Read these threads' headers into `heads`, those it has left out. */
async function readHeads(seam: T3Seam, ids: string[], heads: Map<string, T3Thread>): Promise<void> {
  const queue = ids.filter((id) => !heads.has(id));
  await Promise.all(
    Array.from({ length: Math.min(HEADERS_AT_ONCE, queue.length) }, async () => {
      for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        try {
          heads.set(id, await readThreadHeader(seam, id));
        } catch (err) {
          // Deleted: it works nowhere. Anything else is "could not look", which is the caller's failed read.
          if (!(err instanceof T3Error && err.code === "thread_not_found")) throw err;
        }
      }
    }),
  );
}

/** Each header with its folder. `otherwise` gives the hold of a thread that is neither running nor waiting. */
function bindHeads(heads: Map<string, T3Thread>, projects: T3Project[], otherwise: (h: T3Thread) => string | null): BoundThread[] {
  const roots = new Map(projects.map((p) => [p.id, p.workspaceRoot]));
  return [...heads.values()].flatMap((h) => {
    const path = h.worktreePath ?? roots.get(h.projectId);
    return path ? [{ threadId: h.threadId, title: h.title, path: canonicalPath(path), settled: h.settled || h.archived, hold: headerRuleFor(h)?.reason ?? otherwise(h) }] : [];
  });
}

/**
 * The threads the full read left out: settled and not running. T3 settles a thread with a question still open, so each
 * has its header read, however old it is, but for a subagent the provider runs inside its own turn, whose questions T3
 * puts on the parent.
 */
export async function settledWaiting(seam: T3Seam, known: ThreadFacts): Promise<BoundThread[]> {
  const have = new Set(known.threads.map((t) => t.threadId));
  const native = (t: T3ThreadSummary) => t.creationSource === "provider" && t.relationshipToParent === "subagent" && !t.latestRunId;
  const ids = known.listed.filter((t) => !have.has(t.threadId) && !native(t)).map((t) => t.threadId);
  const heads = new Map<string, T3Thread>();
  await readHeads(seam, ids, heads);
  return bindHeads(heads, (await seam.projects()).filter((p) => !p.deletedAt), () => null);
}

/**
 * Every thread that could hold a folder, each with why it does or null. Throws when T3 cannot answer any part of it.
 * A thread T3 no longer has is left out. `again` is the small read before one delete. It reads the header of each thread
 * bound inside `path` and those above it, each listed as live, each role thread, each unsettled now and each idle subagent
 * under a live thread. Of the last two it skips one that `known`, the full read, had unsettled in another folder, unless
 * it is a role's. One that was settled there is read: it can have been reopened and moved to `path` since.
 * Its settled list is short, so the rest come from `known`: a settled subagent counts once its parent runs again.
 */
export async function worktreeThreads(seam: T3Seam, opts: { roleThreads: string[]; again?: { path: string; known: ThreadFacts } }): Promise<ThreadFacts> {
  const { again } = opts;
  const projects = (await seam.projects()).filter((p) => !p.deletedAt);
  const [open, settled] = await Promise.all([
    listEach(seam, projects, { settled: false }),
    listEach(seam, projects, { settled: true, ...(again ? { statuses: [...T3_LIVE_STATUSES] } : {}) }),
  ]);
  const listed = new Map<string, T3ThreadSummary>();
  // A thread settled or reopened between the two lists is on both: the open reading wins.
  for (const t of [...(again?.known.listed.filter((k) => k.settled !== false) ?? []), ...settled, ...open]) listed.set(t.threadId, t);
  const roles = new Set(opts.roleThreads);
  const bound = again ? again.known.threads.filter((t) => inside(again.path, t.path)).map((t) => t.threadId) : [];
  // By the full read's list: a header read after it can show a thread reopened since.
  const wasOpen = new Set(again?.known.listed.filter((t) => t.settled === false).map((t) => t.threadId));
  const elsewhere = new Set(again?.known.threads.filter((t) => !inside(again.path, t.path) && !t.settled && wasOpen.has(t.threadId) && !roles.has(t.threadId)).map((t) => t.threadId));
  const heads = new Map<string, T3Thread>();
  const read = (ids: string[]) => readHeads(seam, ids, heads);
  const listedLive = [...listed.values()].filter((t) => mayBeLive(t.status)).map((t) => t.threadId);
  const unsettled = [...listed.values()].filter((t) => !t.settled).map((t) => t.threadId);
  await read([...new Set([...listedLive, ...bound, ...[...roles, ...unsettled].filter((id) => !elsewhere.has(id))])]);
  const parentOf = (id: string) => heads.get(id)?.parentThreadId ?? listed.get(id)?.parentThreadId ?? null;
  for (let ids = bound; ids.length > 0; ) {
    ids = [...new Set(ids.map(parentOf))].filter((id): id is string => id !== null && !heads.has(id));
    await read(ids);
  }

  const live = new Set([...heads.values()].filter((h) => headerRuleFor(h)).map((h) => h.threadId));
  const liveAncestor = (id: string): string | null => {
    const seen = new Set([id]);
    for (let cur = parentOf(id); cur && !seen.has(cur); cur = parentOf(cur)) {
      if (live.has(cur)) return cur;
      seen.add(cur);
    }
    return null;
  };
  await read([...listed.values()].filter((t) => t.status === "idle" && t.parentThreadId && !elsewhere.has(t.threadId) && liveAncestor(t.threadId)).map((t) => t.threadId));

  const threads = bindHeads(heads, projects, (h) => {
    if (roles.has(h.threadId) || (!h.settled && titledRole(h.title))) return "it is a role's thread";
    const parent = h.status === "idle" ? liveAncestor(h.threadId) : null;
    return parent ? `its parent ${parent} is running` : null;
  });
  return { threads, listed: [...listed.values()] };
}

async function listEach(seam: T3Seam, projects: T3Project[], filter: { settled: boolean; statuses?: string[] }): Promise<T3ThreadSummary[]> {
  return (await Promise.all(projects.map((p) => listThreads(seam, [p], { ...filter, includeSubagents: true })))).flat();
}
