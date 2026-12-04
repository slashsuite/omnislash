// A scoped user's spinoff records the T3 thread it was dispatched from, and the readying note of that row is sent
// to that thread. So a scoped user may name only a thread of their own. Refused with 403, and nothing queued:
//   - a thread outside the token's `threads` list, when its entry has one (that list is the binding that also
//     keeps out a thread of someone else's the store has not seen yet);
//   - a thread the store records for another user's spinoff (a row with no dispatched_by is the owner's), live
//     or archived;
//   - the builder thread (spinoff.t3_thread_id) of another user's spinoff, or a T3 agent row's thread (an architect,
//     sentinel or muse; an agent row records no user, so this holds for the caller's own agents too);
//   - a team role run's thread.
// Without a `threads` list, a thread the store has never seen is taken as the caller's own.
import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { Store } from "../db/store.ts";
import { ApiFault } from "./fault.ts";

const T3_LAUNCHER = "t3";

function refuse(threadId: string, why: string): never {
  throw new ApiFault("forbidden", 403, `dispatcher_thread_id ${threadId} is ${why}; dispatch from your own T3 thread`);
}

/** Throws 403 when `threadId` is not `actor`'s to name. `allowed` is the token's thread list, when it has one. */
export async function refuseForeignDispatcherThread(
  store: Store,
  actor: string,
  threadId: string | null,
  allowed?: readonly string[],
): Promise<void> {
  if (!threadId) return;
  if (allowed !== undefined && !allowed.includes(threadId)) refuse(threadId, `not one of the threads bound to '${actor}'`);
  // An archive table has its live table's columns (schema.ts archiveOf), which its built type does not carry.
  const archived = store.t.archiveSpinoff as unknown as typeof store.t.spinoff;
  for (const s of [store.t.spinoff, archived]) {
    const notActors = or(isNull(s.dispatched_by), ne(s.dispatched_by, actor));
    const foreign = await store.q
      .select({ id: s.id })
      .from(s)
      .where(and(eq(s.dispatcher_thread_id, threadId), notActors))
      .limit(1);
    if (foreign.length > 0) refuse(threadId, "another user's thread");
    const builder = await store.q.select({ id: s.id }).from(s).where(and(eq(s.t3_thread_id, threadId), notActors)).limit(1);
    if (builder.length > 0) refuse(threadId, "a builder's thread");
  }
  const a = store.t.agent;
  const agent = await store.q
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.session_id, threadId), eq(a.launcher, T3_LAUNCHER)))
    .limit(1);
  if (agent.length > 0) refuse(threadId, "an agent's thread");
  const r = store.t.roleRun;
  const role = await store.q.select({ id: r.id }).from(r).where(eq(r.thread_id, threadId)).limit(1);
  if (role.length > 0) refuse(threadId, "a team role thread");
}
