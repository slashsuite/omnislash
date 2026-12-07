import { UsageError } from "../errors.ts";
import { nightTime } from "../night.ts";
import { warn } from "../output.ts";
import { broadcast, type BroadcastReport } from "./broadcast.ts";
import { T3Error, type T3ScheduledTask } from "./client.ts";
import { t3Seam, type T3Seam } from "./dispatch.ts";

// -----------------------------------------------------------------------------
// The good-night lock's T3 half: `ob t3 night` tells every active thread to stop, and `ob night start` lists
// the scheduled T3 tasks that would still run before the lock ends. Both run on the machine beside T3.
// -----------------------------------------------------------------------------

/** How long `ob night start` waits on T3 for the scheduled list: an unreachable T3 never stalls the lock. */
export const SCHEDULED_TIMEOUT_MS = 5_000;

/**
 * The fixed note `ob t3 night` queues to every active thread. The end is the lock's local HH:MM with no weekday, so
 * the text (and with it the broadcast's retry key) does not change with the day the command runs. Pure.
 */
export function goodNightMessage(until: string): string {
  return `Good night is on until ${nightTime(until, new Date(until))}. Stop at the next checkpoint and end your turn; a run that wakes before then ends its turn at once (skills/ob-good-night).`;
}

/**
 * `ob t3 night`: queue the good-night note to every active thread but the caller's own, through the broadcast
 * (same recipients, same queue mode, same retry key, so a re-run delivers once). With the lock off it refuses
 * and sends nothing.
 */
export async function t3Night(opts: { until: string | null; dryRun?: boolean; self?: string | null; seam?: T3Seam }): Promise<BroadcastReport> {
  if (!opts.until) throw new UsageError("t3 night: good night is off, so there is nothing to tell the threads; start it with `ob night start`");
  return broadcast({
    audience: "threads",
    text: goodNightMessage(opts.until),
    dryRun: opts.dryRun === true,
    ...(opts.self === undefined ? {} : { self: opts.self }),
    ...(opts.seam === undefined ? {} : { seam: opts.seam }),
  });
}

/** One scheduled task that will run before the lock ends, or may: `nextRunAt` is null when T3 gave a time ob cannot read. */
export interface ScheduledBeforeLock {
  id: string;
  title: string;
  project: string;
  nextRunAt: string | null;
}

/** T3's answer is not checked against its type. A next run that is neither a string nor absent is a time ob does not guess at. */
function unreadableNextRun(t: T3ScheduledTask): boolean {
  const at: unknown = t.nextRunAt;
  return at !== null && at !== undefined && typeof at !== "string";
}

async function withTimeout<T>(what: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new T3Error("timeout", `T3 did not list its scheduled tasks within ${ms / 1000}s`)), ms);
  });
  try {
    return await Promise.race([what, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** The enabled tasks whose next run is before `until`, soonest first, then those whose next run ob cannot read. Pure. */
export function dueBefore(tasks: Array<T3ScheduledTask & { project: string }>, until: string): ScheduledBeforeLock[] {
  const end = Date.parse(until);
  const seen = new Set<string>();
  const out: ScheduledBeforeLock[] = [];
  for (const t of tasks) {
    if (!t.enabled || seen.has(t.scheduledTaskId)) continue;
    const nextRunAt = unreadableNextRun(t) ? null : t.nextRunAt;
    // Written so that an absent or unparseable time (NaN) is skipped too.
    if (!unreadableNextRun(t) && !(Date.parse(nextRunAt ?? "") < end)) continue;
    seen.add(t.scheduledTaskId);
    out.push({ id: t.scheduledTaskId, title: t.title, project: t.project, nextRunAt });
  }
  const order = (t: ScheduledBeforeLock) => (t.nextRunAt === null ? Number.MAX_VALUE : Date.parse(t.nextRunAt));
  return out.sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title));
}

/**
 * Every T3 project's scheduled tasks that will run before the lock ends (`list_scheduled_tasks` per project).
 * Lists only: pausing them is the good-night skill's. Warns once for each task whose next run ob cannot read, and
 * throws when T3 cannot answer within the timeout.
 */
export async function scheduledBeforeLock(until: string, opts: { seam?: T3Seam; timeoutMs?: number } = {}): Promise<ScheduledBeforeLock[]> {
  const read = async () => {
    const seam = opts.seam ?? (await t3Seam());
    if (!seam.scheduledTasks) throw new T3Error("refused", "this T3 has no list_scheduled_tasks tool");
    const projects = (await seam.projects()).filter((p) => !p.deletedAt);
    const lists = await Promise.all(projects.map(async (p) => (await seam.scheduledTasks!(p.id)).map((t) => ({ ...t, project: p.title }))));
    return lists.flat();
  };
  const tasks = await withTimeout(read(), opts.timeoutMs ?? SCHEDULED_TIMEOUT_MS);
  for (const t of new Map(tasks.filter(unreadableNextRun).map((t) => [t.scheduledTaskId, t])).values()) {
    warn(`warning: T3 gave a next run ob cannot read for the scheduled task ${t.title} (${t.scheduledTaskId}): expected a string, got ${typeof t.nextRunAt}`);
  }
  return dueBefore(tasks, until);
}

/** The lines `ob night start` prints under the lock line. Pure. */
export function renderScheduled(tasks: ScheduledBeforeLock[], until: string, now: Date = new Date()): string[] {
  if (tasks.length === 0) return [`No scheduled T3 task runs before ${nightTime(until, now)}.`];
  return [
    `Scheduled T3 tasks that run before ${nightTime(until, now)}:`,
    ...tasks.map((t) => `  ${t.nextRunAt === null ? "time unknown" : nightTime(t.nextRunAt, now)}  ${t.title}  [${t.project}]  ${t.id}`),
    "ob night start pauses none of them; the ob-good-night skill pauses each with schedule_task enabled: false.",
  ];
}
