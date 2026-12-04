// A scoped user's spinoff records the T3 thread it was dispatched from, and the readying note of that row is sent
// to that thread. So a scoped user may name only a thread that is theirs as far as the server can tell: one in
// their token's `threads` list, or the builder thread (spinoff.t3_thread_id) of one of their own launched spinoffs.
// Anything else is refused with 403 and nothing is queued; a dispatch that names no thread is not checked. Even a
// thread of theirs is refused when it is the owner's or a role run's (see foreignClaim).
//
// A thread in the token's `threads` list is the server owner's word, so it outranks another scoped user's claim on
// that thread (their spinoff, builder thread or T3 agent row). It does not outrank the owner's own rows, a team role
// run, or the same thread bound to another token.
//
// The threads a scoped user records elsewhere are checked the same way: the builder thread and session a stamp
// writes (refuseForeignStampThread) and the session an agent registers with (refuseForeignAgentThread), so a user
// cannot record another user's thread as their own, which would both free it for their dispatch and refuse it to
// its owner.
//
// The limit: the server cannot ask T3 who owns a thread. A thread it has never seen, stamped first by a scoped user
// onto their own launched row, is taken as theirs. Binding every user's threads with `--thread` closes that, since a
// thread bound to one token is refused to every other.
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { builderIdOf } from "../../../../platform/cli-coord/src/clean-repo.ts";
import type { Store } from "../db/store.ts";
import { ApiFault } from "./fault.ts";

const T3_LAUNCHER = "t3";
// A row counts as its user's builder thread only once a launch stamped it: a failed or pending row's thread
// was never shown to be theirs.
const LAUNCHED = ["launched", "ready-for-gate", "merged"];

/** Who the guard checks for. `bound` is the caller's own token list; `boundElsewhere`, every other token's. */
export interface ThreadCaller {
  actor: string;
  bound?: readonly string[];
  boundElsewhere: readonly string[];
}

function refuse(field: string, threadId: string, why: string): never {
  throw new ApiFault("forbidden", 403, `${field} ${threadId} is ${why}`);
}

// An archive table has its live table's columns (schema.ts archiveOf), which its built type does not carry.
function spinoffTables(store: Store) {
  return [store.t.spinoff, store.t.archiveSpinoff as unknown as typeof store.t.spinoff];
}

/** Whether `threadId` is the builder thread of one of `actor`'s own launched spinoffs, live or archived. */
async function ownBuilderThread(store: Store, actor: string, threadId: string): Promise<boolean> {
  for (const s of spinoffTables(store)) {
    const own = await store.q
      .select({ id: s.id })
      .from(s)
      .where(and(eq(s.t3_thread_id, threadId), eq(s.dispatched_by, actor), inArray(s.status, LAUNCHED)))
      .limit(1);
    if (own.length > 0) return true;
  }
  return false;
}

/** Whether `threadId` is the builder thread recorded on any of `actor`'s own spinoffs, live or archived, in any status. */
async function recordedOnOwnRow(store: Store, actor: string, threadId: string): Promise<boolean> {
  for (const s of spinoffTables(store)) {
    const own = await store.q
      .select({ id: s.id })
      .from(s)
      .where(and(eq(s.t3_thread_id, threadId), eq(s.dispatched_by, actor)))
      .limit(1);
    if (own.length > 0) return true;
  }
  return false;
}

/**
 * Why `threadId` is someone else's, or null. Always refused: bound to another token, recorded as the dispatcher or
 * builder thread of the owner's spinoff (no dispatched_by), live or archived, or a team role run's thread. Refused
 * unless the thread is in the caller's own `threads` list: the dispatcher or builder thread of another user's
 * spinoff, or a T3 agent row's session that is not one of the caller's own builder threads (an agent row records no
 * user). `exceptAgent` leaves out the agent row being registered, so an agent may register its own session again.
 */
async function foreignClaim(store: Store, caller: ThreadCaller, threadId: string, exceptAgent?: string): Promise<string | null> {
  if (caller.boundElsewhere.includes(threadId)) return "bound to another user's token";
  const listed = caller.bound?.includes(threadId) ?? false;
  for (const s of spinoffTables(store)) {
    for (const [col, what] of [[s.dispatcher_thread_id, "thread"], [s.t3_thread_id, "builder thread"]] as const) {
      const owners = await store.q.select({ id: s.id }).from(s).where(and(eq(col, threadId), isNull(s.dispatched_by))).limit(1);
      if (owners.length > 0) return `the owner's ${what}`;
      if (listed) continue;
      const others = await store.q
        .select({ id: s.id })
        .from(s)
        .where(and(eq(col, threadId), isNotNull(s.dispatched_by), ne(s.dispatched_by, caller.actor)))
        .limit(1);
      if (others.length > 0) return `another user's ${what}`;
    }
  }
  const r = store.t.roleRun;
  const role = await store.q.select({ id: r.id }).from(r).where(eq(r.thread_id, threadId)).limit(1);
  if (role.length > 0) return "a team role thread";
  if (listed) return null;
  const a = store.t.agent;
  const agent = await store.q
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.session_id, threadId), eq(a.launcher, T3_LAUNCHER), ...(exceptAgent ? [ne(a.id, exceptAgent)] : [])))
    .limit(1);
  if (agent.length > 0 && !(await ownBuilderThread(store, caller.actor, threadId))) return "an agent's thread";
  return null;
}

/** Throws 403 unless `threadId` (a POST /spinoffs dispatcher_thread_id) is the caller's as far as the server can tell. */
export async function refuseForeignDispatcherThread(store: Store, caller: ThreadCaller, threadId: string | null): Promise<void> {
  if (!threadId) return;
  const field = "dispatcher_thread_id";
  const listed = caller.bound?.includes(threadId) ?? false;
  if (!listed && !(await ownBuilderThread(store, caller.actor, threadId))) {
    refuse(
      field,
      threadId,
      caller.bound === undefined
        ? `not bound to '${caller.actor}': bind it with \`ob api-token add ${caller.actor} --thread <id>\`, or dispatch without one`
        : `not one of the threads bound to '${caller.actor}'`,
    );
  }
  const why = await foreignClaim(store, caller, threadId);
  if (why) refuse(field, threadId, `${why}; dispatch from your own T3 thread`);
}

/**
 * Throws 403 when row `rowId` exists and was not dispatched by the caller: a scoped token claims and stamps only its
 * own rows (dispatched_by is written on insert only, so this read cannot race the write that follows). Returns the
 * row's builder id, or null when there is no such row (the handler then answers for it).
 */
export async function refuseForeignRow(store: Store, caller: ThreadCaller, rowId: number, verb: string): Promise<string | null> {
  const s = store.t.spinoff;
  const [row] = await store.q
    .select({ by: s.dispatched_by, agent_id: s.agent_id, branch: s.branch, repo: s.repo, ticket_ref: s.ticket_ref, trial_leg: s.trial_leg })
    .from(s)
    .where(eq(s.id, rowId))
    .limit(1);
  if (!row) return null;
  if (row.by !== caller.actor) {
    throw new ApiFault("forbidden", 403, `spinoff #${rowId} was not dispatched by '${caller.actor}': a scoped token ${verb} only its own rows`);
  }
  return builderIdOf(row);
}

/**
 * Throws 403 when a scoped stamp of row `rowId` is not of the caller's own row, or records someone else's thread as
 * its builder thread or session. The row's own builder agent is left out of the agent check when one of the caller's
 * rows already records the thread: the stamp registers that agent again, and a relaunch adopts the thread an earlier
 * row of the same ticket left open.
 */
export async function refuseForeignStampThread(
  store: Store,
  caller: ThreadCaller,
  rowId: number,
  threads: { field: string; id: string | null }[],
): Promise<void> {
  const builder = (await refuseForeignRow(store, caller, rowId, "stamps")) ?? undefined;
  // A launched stamp registers the builder agent again (session, launcher, worktree), so any write counts.
  if (builder !== undefined) await refuseAgentTakeover(store, caller, builder, { sessionId: null, any: true });
  for (const { field, id } of threads) {
    if (!id) continue;
    // The builder id comes from the row's branch, which the caller chose, so it is left out only when one of the
    // caller's own rows already records this thread: a role agent's id never earns its thread that way.
    const except = builder !== undefined && (await recordedOnOwnRow(store, caller.actor, id)) ? builder : undefined;
    const why = await foreignClaim(store, caller, id, except);
    if (why) refuse(field, id, why);
  }
}

/**
 * Throws 403 when a scoped write would change or remove T3 agent `agentId` while it runs in a thread that is not the
 * caller's (recorded on one of their own rows, or in their token's list). The agent row is what keeps an architect's
 * or other agent's thread refused, so moving it to another session or launcher, or finishing it, would leave that
 * thread unseen and free to claim. `any` refuses every write to such an agent (a stamp re-registers the whole row).
 */
async function refuseAgentTakeover(
  store: Store,
  caller: ThreadCaller,
  agentId: string,
  change: { sessionId: string | null; launcher?: string | null; removes?: boolean; any?: boolean },
): Promise<void> {
  const a = store.t.agent;
  const [agent] = await store.q
    .select({ session: a.session_id })
    .from(a)
    .where(and(eq(a.id, agentId), eq(a.launcher, T3_LAUNCHER)))
    .limit(1);
  if (!agent?.session) return;
  if (caller.bound?.includes(agent.session) || (await recordedOnOwnRow(store, caller.actor, agent.session))) return;
  const moves =
    change.any === true ||
    change.removes === true ||
    (change.sessionId !== null && change.sessionId !== agent.session) ||
    (change.launcher != null && change.launcher !== T3_LAUNCHER);
  if (moves) {
    throw new ApiFault("forbidden", 403, `agent ${agentId} runs in a thread that is not '${caller.actor}''s: a scoped token cannot move or finish it`);
  }
}

/**
 * Throws 403 when a scoped POST /agents records someone else's thread as the agent's session, or moves or finishes
 * a T3 agent that runs in a thread not the caller's.
 */
export async function refuseForeignAgentThread(
  store: Store,
  caller: ThreadCaller,
  agentId: string,
  sessionId: string | null,
  action: { removes: boolean; launcher: string | null },
): Promise<void> {
  await refuseAgentTakeover(store, caller, agentId, { sessionId, launcher: action.launcher, removes: action.removes });
  if (!sessionId) return;
  // Writing an agent's own session back (a heartbeat or status register) records nothing new, so claims nothing.
  const a = store.t.agent;
  const [same] = await store.q.select({ id: a.id }).from(a).where(and(eq(a.id, agentId), eq(a.session_id, sessionId))).limit(1);
  if (same) return;
  const why = await foreignClaim(store, caller, sessionId, agentId);
  if (why) refuse("session_id", sessionId, why);
}
