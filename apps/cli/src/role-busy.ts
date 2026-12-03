// Whether a role run's thread may be disturbed: `ob role tick` ends only a run whose thread is quiet.
import { T3_LIVE_STATUSES, type T3Thread } from "./t3/client.ts";

/** Why a live thread may not be disturbed, or null when it is idle. Pure. */
export function busyReason(thread: Pick<T3Thread, "status" | "pendingRequestCount" | "activeRunId">, queued: number | null): string | null {
  if ((thread.pendingRequestCount ?? 0) > 0) return `it has ${thread.pendingRequestCount} pending request(s) waiting on the owner`;
  if ((T3_LIVE_STATUSES as readonly string[]).includes(thread.status) || thread.activeRunId) return `it has a run in flight (${thread.status})`;
  if (queued === null) return "its queue could not be read, so it may be holding messages";
  if (queued > 0) return `it holds ${queued} queued message(s)`;
  return null;
}
