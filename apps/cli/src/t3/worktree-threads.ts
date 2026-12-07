import { isT3ThreadStatus, T3_LIVE_STATUSES, T3Error, type T3Project, type T3Thread, type T3ThreadSummary } from "./client.ts";
import { canonicalPath, readThreadHeader, type T3Seam } from "./dispatch.ts";
import { headerRuleFor, listThreads, titledRole } from "./settle-sweep.ts";

// Which T3 threads work in which folder, for `ob spinoff sweep`. The folder is on a thread's header only, so a header
// is read for every thread that could hold one: each unsettled thread, a settled one T3 lists as live (settled is
// organisational, a settled thread can still run), each role thread, and an idle subagent under a live thread,
// because T3 shows a working subagent as idle. A settled thread that finished is idle and holds nothing.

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

/**
 * Every thread that could hold a folder, each with why it does or null. Throws when T3 cannot answer any part of it.
 * A thread T3 no longer has is left out. `again` is the small read before one delete: of the threads `known` from the
 * full read, only those bound inside `path`, the threads above them and those listed as live have their header read.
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
  for (const t of [...(again?.known.listed.filter((k) => k.settled) ?? []), ...settled, ...open]) listed.set(t.threadId, t);
  const roles = new Set(opts.roleThreads);
  const bound = again ? again.known.threads.filter((t) => inside(again.path, t.path)).map((t) => t.threadId) : [];
  const elsewhere = new Set(again?.known.threads.map((t) => t.threadId).filter((id) => !bound.includes(id)));
  const heads = new Map<string, T3Thread>();
  const read = async (ids: string[]) => {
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
  };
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

  const roots = new Map(projects.map((p) => [p.id, p.workspaceRoot]));
  const out: BoundThread[] = [];
  for (const h of heads.values()) {
    const path = h.worktreePath ?? roots.get(h.projectId);
    if (!path) continue;
    const role = roles.has(h.threadId) || (!h.settled && titledRole(h.title));
    const parent = h.status === "idle" ? liveAncestor(h.threadId) : null;
    const hold = headerRuleFor(h)?.reason ?? (role ? "it is a role's thread" : parent ? `its parent ${parent} is running` : null);
    out.push({ threadId: h.threadId, title: h.title, path: canonicalPath(path), settled: h.settled || h.archived, hold });
  }
  return { threads: out, listed: [...listed.values()] };
}

async function listEach(seam: T3Seam, projects: T3Project[], filter: { settled: boolean; statuses?: string[] }): Promise<T3ThreadSummary[]> {
  return (await Promise.all(projects.map((p) => listThreads(seam, [p], { ...filter, includeSubagents: true })))).flat();
}
