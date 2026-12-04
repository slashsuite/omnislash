// A scoped user's spinoff records the T3 thread it was dispatched from, and the readying note of that row is sent
// to that thread. So a scoped user may name only a thread that is theirs as far as the server can tell: one in
// their token's `threads` list, or the builder thread (spinoff.t3_thread_id) of one of their own spinoffs. Anything
// else is refused with 403 and nothing is queued; a dispatch that names no thread is not checked. Even a thread of theirs is refused when it
// is bound to another token, or the store records it for someone else (see foreignClaim).
//
// The builder thread a scoped user stamps onto a spinoff is checked the same way (refuseForeignStampThread), so a
// user cannot record another user's thread as their own builder thread, which would both free it for their own
// dispatch and refuse it to its owner.
//
// The limit: the server cannot ask T3 who owns a thread. A thread it has never seen, stamped first by a scoped user
// as their builder thread, is taken as theirs. Binding every user's threads with `--thread` closes that, since a
// thread bound to one token is refused to every other.
import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { Store } from "../db/store.ts";
import { ApiFault } from "./fault.ts";

const T3_LAUNCHER = "t3";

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

/** Whether `threadId` is the builder thread of one of `actor`'s own spinoffs, live or archived. */
async function ownBuilderThread(store: Store, actor: string, threadId: string): Promise<boolean> {
  for (const s of spinoffTables(store)) {
    const own = await store.q.select({ id: s.id }).from(s).where(and(eq(s.t3_thread_id, threadId), eq(s.dispatched_by, actor))).limit(1);
    if (own.length > 0) return true;
  }
  return false;
}

/**
 * Why `threadId` is someone else's, or null: bound to another token, recorded as the dispatcher or builder thread
 * of another user's spinoff (a row with no dispatched_by is the owner's), live or archived, a team role run's thread,
 * or a T3 agent row's thread. An agent row records no user, so it counts as the caller's only when the thread is
 * also the builder thread of one of their own spinoffs (a T3 builder's agent row carries its thread).
 */
async function foreignClaim(store: Store, caller: ThreadCaller, threadId: string): Promise<string | null> {
  if (caller.boundElsewhere.includes(threadId)) return "bound to another user's token";
  for (const s of spinoffTables(store)) {
    const notActors = or(isNull(s.dispatched_by), ne(s.dispatched_by, caller.actor));
    const dispatcher = await store.q.select({ id: s.id }).from(s).where(and(eq(s.dispatcher_thread_id, threadId), notActors)).limit(1);
    if (dispatcher.length > 0) return "another user's thread";
    const builder = await store.q.select({ id: s.id }).from(s).where(and(eq(s.t3_thread_id, threadId), notActors)).limit(1);
    if (builder.length > 0) return "another user's builder thread";
  }
  const r = store.t.roleRun;
  const role = await store.q.select({ id: r.id }).from(r).where(eq(r.thread_id, threadId)).limit(1);
  if (role.length > 0) return "a team role thread";
  const a = store.t.agent;
  const agent = await store.q
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.session_id, threadId), eq(a.launcher, T3_LAUNCHER)))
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
 * Throws 403 when a scoped stamp of row `rowId` records someone else's thread as a builder thread (t3_thread_id, or a
 * t3 session_id), or records any thread on another user's row, which would take that user's credit for their builder
 * thread or tie the caller's own thread to a row not theirs. The owner's rows (no dispatched_by) stay stampable, so a
 * scoped drain can launch them.
 */
export async function refuseForeignStampThread(
  store: Store,
  caller: ThreadCaller,
  rowId: number,
  threads: { field: string; id: string | null }[],
): Promise<void> {
  if (!threads.some((t) => t.id)) return;
  const s = store.t.spinoff;
  const [row] = await store.q.select({ by: s.dispatched_by }).from(s).where(eq(s.id, rowId)).limit(1);
  if (row?.by && row.by !== caller.actor) {
    throw new ApiFault("forbidden", 403, `spinoff #${rowId} was dispatched by another user: a stamp may record a thread only on your own rows`);
  }
  for (const { field, id } of threads) {
    if (!id) continue;
    const why = await foreignClaim(store, caller, id);
    if (why) refuse(field, id, why);
  }
}
