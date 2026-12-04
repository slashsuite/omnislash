// A scoped user's spinoff records the T3 thread it was dispatched from, and the readying note of that row is sent
// to that thread. So a scoped user may name only a thread of their own: one the store already records for another
// user's spinoff (a row with no dispatched_by is the owner's) or for a team role run is refused with 403, and
// nothing is queued. A thread the store has never seen is taken as the caller's own.
import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { Store } from "../db/store.ts";
import { ApiFault } from "./fault.ts";

/** Throws 403 when `threadId` already belongs to someone other than `actor`. */
export async function refuseForeignDispatcherThread(store: Store, actor: string, threadId: string | null): Promise<void> {
  if (!threadId) return;
  const s = store.t.spinoff;
  const foreign = await store.q
    .select({ id: s.id })
    .from(s)
    .where(and(eq(s.dispatcher_thread_id, threadId), or(isNull(s.dispatched_by), ne(s.dispatched_by, actor))))
    .limit(1);
  if (foreign.length > 0) {
    throw new ApiFault("forbidden", 403, `dispatcher_thread_id ${threadId} is another user's thread; dispatch from your own T3 thread`);
  }
  const r = store.t.roleRun;
  const role = await store.q.select({ id: r.id }).from(r).where(eq(r.thread_id, threadId)).limit(1);
  if (role.length > 0) {
    throw new ApiFault("forbidden", 403, `dispatcher_thread_id ${threadId} is a team role thread; dispatch from your own T3 thread`);
  }
}
