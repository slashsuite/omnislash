// `ob night`: the good-night lock. The subcommands, the flags and every printed line live HERE, once; the local
// command and the API client differ only in the backend they pass (the store, or HTTP), so the two cannot print two
// formats or exit with two sets of codes. The rules are `../night.ts`.
import { hostname } from "node:os";
import type { Ctx } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import {
  DEFAULT_UNTIL,
  nextUntil,
  nightLine,
  nightReadWarning,
  nightTime,
  readNightLock,
  removeNightFile,
  startNight,
  endNight,
  writeNightFile,
  type NightEndResult,
  type NightRead,
  type NightStartResult,
} from "../night.ts";
import { print, warn, type Mode } from "../output.ts";
import { inferProjectSpec } from "../project.ts";
import { renderScheduled, scheduledBeforeLock, type ScheduledBeforeLock } from "../t3/night.ts";

export interface NightBackend {
  read(): Promise<NightRead>;
  start(input: { until: string; host: string }): Promise<NightStartResult>;
  end(input: { why: string | null; project: string | null }): Promise<NightEndResult>;
  /** The scheduled T3 tasks that run before `until`, read on this machine beside T3; it pauses none. */
  scheduled?(until: string): Promise<ScheduledBeforeLock[]>;
}

export interface NightCtx {
  args: string[];
  flags: Record<string, unknown>;
  mode: Mode;
  exit?: number;
}

const SUBCOMMANDS = "start|status|end";

/** `ob night status` exit codes: 0 locked, 1 off (an answer, not a failure), 3 the lock could not be read. */
const NIGHT_STATUS_UNREADABLE = 3;

const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g;

/**
 * A refusal names the lock's end as an ISO time, since it may come from the API host; print it as this machine's wall
 * time, the way `night status` does, so the two never show two zones.
 */
async function localTimes<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    if (e instanceof AppError) e.message = e.message.replace(ISO_TIME, (iso) => nightTime(iso));
    throw e;
  }
}

function flag(ctx: NightCtx, name: string): string | undefined {
  const v = ctx.flags[name];
  return typeof v === "string" ? v : undefined;
}

/** Write or delete this machine's mirror; a home that cannot be written warns, it never fails the command. */
function mirror(what: () => void): void {
  try {
    what();
  } catch (e) {
    warn(`warning: could not update ~/.cache/ob-good-night: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function runNight(ctx: NightCtx, be: NightBackend): Promise<void> {
  const sub = ctx.args[0] ?? "status";
  if (ctx.args.length > 1) throw new UsageError(`night ${sub} takes no arguments, got '${ctx.args.slice(1).join(" ")}'`);

  if (sub === "start") {
    const until = nextUntil(flag(ctx, "until") ?? DEFAULT_UNTIL);
    const r = await localTimes(be.start({ until, host: hostname() }));
    mirror(() => writeNightFile(r.lock.until));
    // The lock is written and is what matters: a T3 that cannot list its tasks is one warning, never a failure.
    let scheduled: ScheduledBeforeLock[] | null = null;
    if (be.scheduled && ctx.mode !== "quiet") {
      try {
        scheduled = await be.scheduled(r.lock.until);
      } catch (e) {
        warn(`warning: could not list the scheduled T3 tasks: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`);
      }
    }
    if (ctx.mode === "json") print(JSON.stringify({ locked: true, until: r.lock.until, started_host: r.lock.started_host, replaced_until: r.replaced_until, scheduled }, null, 2));
    else if (ctx.mode === "quiet") print(r.lock.until);
    else {
      print(r.replaced_until !== null ? `Good night moved from ${nightTime(r.replaced_until)} to ${nightTime(r.lock.until)}.` : nightLine(r.lock));
      if (scheduled) print(renderScheduled(scheduled, r.lock.until).join("\n"));
    }
    return;
  }

  if (sub === "status") {
    let read: NightRead;
    try {
      read = await be.read();
    } catch (e) {
      const line = nightReadWarning(e);
      warn(line);
      if (ctx.mode === "json") print(JSON.stringify({ locked: null, until: null, started_host: null, error: line.replace(/^warning: could not read the good-night lock: /, "") }, null, 2));
      ctx.exit = NIGHT_STATUS_UNREADABLE;
      return;
    }
    const lock = read.lock;
    if (ctx.mode === "json") print(JSON.stringify({ locked: lock !== null, until: lock?.until ?? null, started_host: lock?.started_host ?? null }, null, 2));
    else if (ctx.mode === "quiet") print(lock?.until ?? "");
    else print(lock ? nightLine(lock) : "Good night is off.");
    if (!lock) ctx.exit = 1;
    return;
  }

  if (sub === "end") {
    const urgent = flag(ctx, "urgent");
    if (urgent !== undefined && urgent.trim() === "") throw new UsageError('night end --urgent needs the reason: ob night end --urgent "<why>"');
    // The project is resolved on this machine, as `ob add` does, so an API call never asks the server's cwd.
    const project = flag(ctx, "project") ?? flag(ctx, "repo") ?? (urgent !== undefined ? (inferProjectSpec(process.cwd())?.name ?? null) : null);
    const r = await localTimes(be.end({ why: urgent?.trim() ?? null, project }));
    if (r.ended) mirror(() => removeNightFile());
    if (ctx.mode === "json") print(JSON.stringify({ ended: r.ended, lock_was: r.lock_was, why: r.ended ? (urgent?.trim() ?? null) : null }, null, 2));
    else if (ctx.mode === "quiet") print(r.ended ? "ended" : "off");
    else print(r.ended ? `Good night ended early: ${urgent?.trim()}` : "Good night is off.");
    return;
  }

  throw new UsageError(`unknown night subcommand '${sub}' (${SUBCOMMANDS})`);
}

/** The backend over a store this process opened. */
function storeNightBackend(store: NonNullable<Ctx["store"]> | Ctx["db"]): NightBackend {
  return {
    read: () => readNightLock(store),
    start: (input) => startNight(store, input),
    end: (input) => endNight(store, input),
    scheduled: (until) => scheduledBeforeLock(until),
  };
}

export async function cmdNight(ctx: Ctx): Promise<void> {
  const c: NightCtx = { args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode };
  await runNight(c, storeNightBackend(ctx.store ?? ctx.db));
  if (c.exit !== undefined) ctx.exit = c.exit;
}
