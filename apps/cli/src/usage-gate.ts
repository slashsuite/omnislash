import { readFileSync } from "node:fs";
import { AppError, UsageError } from "./errors.ts";
import { cacheCheckedAt, pacingSource, readWeeklyFromDoc, t3Cache, type PacingProvider, type PacingSource, type WeeklyWindow } from "./commands/usage.ts";
import { print, type Mode } from "./output.ts";

/**
 * The critical-only line (OS-108, OS-129). At this share of the active models profile's weekly usage or above,
 * until the window resets, only critical tickets are worked: `ob next` lists only them and a dispatch or
 * send-back of anything else is refused. Jacobus, 2026-11-20: "when we reach 95% of the weekly usage, we will
 * only do critical tickets." Raised to 98% by Jacobus, 2026-11-23: "5% is still a lot of usage."
 */
const CRITICAL_ONLY_PERCENT = 98;

/**
 * The pace line: used this many points over the weekday share of the week gone (`weekdayElapsedPercent`) reads
 * as ahead. While ahead, only critical, urgent, flake and high tickets are dispatched and listed by `ob next`.
 */
const PACING_AHEAD_POINTS = 10;

/** The effective priorities that still dispatch while usage is ahead of the week. */
const PACE_ALLOWED: ReadonlySet<string> = new Set(["critical", "urgent", "flake", "high"]);

/** The cache is T3's; older than this, its numbers are not trusted to say the line is not crossed. */
const USAGE_CACHE_MAX_AGE_MIN = 60;

type UsageGate =
  | { unknown: false; active: boolean; usedPercent: number; resetsAt: string; provider: PacingProvider }
  | { unknown: true; why: string };

type PaceGate =
  | { unknown: false; ahead: boolean; usedPercent: number; elapsedPercent: number; resetsAt: string; provider: PacingProvider }
  | { unknown: true; why: string };

type UsageRead = { unknown: false; weekly: WeeklyWindow; resets: number; provider: PacingProvider } | { unknown: true; why: string };

/**
 * Read the active profile's weekly window from T3's cache (`OB_USAGE_T3_CACHE` overrides the path). A missing or
 * unreadable file, no weekly window, a `checkedAt` older than an hour or no readable `resetsAt` is `unknown`:
 * it never blocks, and the caller says so. Both lines read through this one function.
 */
function readUsage(now: Date, file: string | undefined, source: PacingSource): UsageRead {
  const path = file ?? t3Cache(process.env, source);
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { unknown: true, why: `no readable usage cache at ${path}` };
  }
  const weekly = readWeeklyFromDoc(doc, now, source.windowId);
  if (!weekly) return { unknown: true, why: `no ${source.windowId} window in ${path}` };
  const checkedAt = cacheCheckedAt(doc);
  const checked = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  if (Number.isNaN(checked)) return { unknown: true, why: `no checkedAt in ${path}` };
  const ageMin = (now.getTime() - checked) / 60000;
  if (ageMin > USAGE_CACHE_MAX_AGE_MIN) return { unknown: true, why: `the usage cache was last checked ${Math.round(ageMin)} minutes ago` };
  const resets = Date.parse(weekly.resetsAt);
  if (Number.isNaN(resets)) return { unknown: true, why: `no readable resetsAt in ${path}` };
  return { unknown: false, weekly, resets, provider: source.provider };
}

/** The critical-only line from one read. Pure. */
function criticalOf(u: UsageRead, now: Date): UsageGate {
  if (u.unknown) return u;
  const active = u.weekly.usedPercent >= CRITICAL_ONLY_PERCENT && now.getTime() < u.resets;
  return { unknown: false, active, usedPercent: u.weekly.usedPercent, resetsAt: u.weekly.resetsAt, provider: u.provider };
}

/**
 * The pace line from one read. Ahead is judged on the gap as printed (rounded), so a refusal never shows a gap of
 * exactly 10 points under a rule that says more than 10. Pure.
 */
function paceOf(u: UsageRead, now: Date): PaceGate {
  if (u.unknown) return u;
  const { usedPercent, elapsedPercent, resetsAt } = u.weekly;
  const ahead = pointsAhead(u.weekly) > PACING_AHEAD_POINTS && now.getTime() < u.resets;
  return { unknown: false, ahead, usedPercent, elapsedPercent, resetsAt, provider: u.provider };
}

/** Whether the critical-only line holds now, from `readUsage`. */
export function criticalOnlyGate(now: Date = new Date(), file?: string, source: PacingSource = pacingSource()): UsageGate {
  return criticalOf(readUsage(now, file, source), now);
}

/** Whether usage is more than `PACING_AHEAD_POINTS` ahead of the weekday share of the week gone, from `readUsage`. */
export function paceGate(now: Date = new Date(), file?: string, source: PacingSource = pacingSource()): PaceGate {
  return paceOf(readUsage(now, file, source), now);
}

/**
 * The dispatch gate's usage lines as two flags, read once where T3's usage cache is (the machine running
 * `ob role tick`) and handed to a reader that may run on the server. An unknown usage applies neither line, as
 * the dispatch gate does.
 */
export interface DispatchUsage {
  /** Past the critical-only line: only a critical item dispatches. */
  criticalOnly: boolean;
  /** More than the pace line ahead of the week: only critical, urgent, flake and high dispatch. */
  paceAhead: boolean;
}

/** No usage line applies. */
export const NO_USAGE_LINE: DispatchUsage = { criticalOnly: false, paceAhead: false };

/** The dispatch gate's two lines now, from `readUsage`. */
export function dispatchUsage(now: Date = new Date(), file?: string, source: PacingSource = pacingSource()): DispatchUsage {
  const read = readUsage(now, file, source);
  const gate = criticalOf(read, now);
  if (gate.unknown) return NO_USAGE_LINE;
  if (gate.active) return { criticalOnly: true, paceAhead: false };
  const pace = paceOf(read, now);
  return { criticalOnly: false, paceAhead: !pace.unknown && pace.ahead };
}

/**
 * Whether an item gets past the dispatch gate's usage lines with no override: `critical` is its stored priority
 * being critical, `effectivePriority` the name `ob show` prints. The same rule `refuseDispatchOverUsage` applies. Pure.
 */
export function dispatchesUnderUsage(usage: DispatchUsage, item: { critical: boolean; effectivePriority: string }): boolean {
  if (usage.criticalOnly) return item.critical;
  if (usage.paceAhead) return PACE_ALLOWED.has(item.effectivePriority);
  return true;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `Tue 03:00`, in local time. Pure. */
export function resetWhen(resetsAt: string): string {
  const d = new Date(resetsAt);
  return `${DAYS[d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** `Claude`, or `Gemini` for Antigravity. Pure. */
function providerWord(provider: PacingProvider | undefined): string {
  return provider === "antigravity" ? "Gemini" : "Claude";
}

/** The one line: `Weekly Claude usage is 96% (resets Tue 03:00): critical only.` (or Gemini for Antigravity). Pure. */
export function criticalOnlyLine(g: { usedPercent: number; resetsAt: string; provider?: PacingProvider }): string {
  return `Weekly ${providerWord(g.provider)} usage is ${g.usedPercent}% (resets ${resetWhen(g.resetsAt)}): critical only.`;
}

type PaceFigures = { usedPercent: number; elapsedPercent: number; resetsAt: string; provider?: PacingProvider };

/** Points ahead, rounded as shown. Pure. */
const pointsAhead = (g: PaceFigures): number => Math.round(g.usedPercent - g.elapsedPercent);

/** `ob next`'s line while ahead: `Weekly Claude usage is 11 points ahead of the week (18% used, 7% gone, resets Tue 03:00): high and above only.` Pure. */
function paceLine(g: PaceFigures): string {
  return `Weekly ${providerWord(g.provider)} usage is ${pointsAhead(g)} points ahead of the week (${g.usedPercent}% used, ${Math.round(g.elapsedPercent)}% gone, resets ${resetWhen(g.resetsAt)}): high and above only.`;
}

/** The dispatch refusal while ahead. Pure. */
function paceRefusal(g: PaceFigures, ref: string, priority: string): string {
  return (
    `not dispatched: weekly ${providerWord(g.provider)} usage is ${g.usedPercent}%, ${Math.round(g.elapsedPercent)}% of the week gone ` +
    `(${pointsAhead(g)} points ahead, resets ${resetWhen(g.resetsAt)}): ${ref} is ${priority}; only critical, urgent, flake and high dispatch while ahead. ` +
    `Nothing was queued. Override with --no-pace '<why>'.`
  );
}

/** What an unknown usage reads as. Never silent, never a block. `pace` when the 10-point line was asked too. Pure. */
function usageUnknownLine(why: string, pace: boolean): string {
  return pace
    ? `usage unknown (${why}): the ${CRITICAL_ONLY_PERCENT}% and ${PACING_AHEAD_POINTS}-point lines are not applied`
    : `usage unknown (${why}): the ${CRITICAL_ONLY_PERCENT}% critical-only line is not applied`;
}

let warnedUnknown = false;

/** Print the unknown line on stderr, once per command run, so `--json` output stays valid. */
function warnUsageUnknownOnce(why: string, pace: boolean): void {
  if (warnedUnknown) return;
  warnedUnknown = true;
  process.stderr.write(`${usageUnknownLine(why, pace)}\n`);
}

/** Tests only: let the next unknown read print again. */
export function resetUsageUnknownWarning(): void {
  warnedUnknown = false;
}

/** A bad `--over-usage` is refused first: an empty reason, or a run from an agent thread. It is Jacobus's, from his own terminal. */
function checkOverUsageFlag(why: string | null): void {
  if (why !== null && why.trim() === "") throw new UsageError("--over-usage needs a reason: --over-usage '<why>'");
  if (why !== null && process.env.T3CODE_THREAD_ID?.trim()) {
    throw new AppError("--over-usage is refused from a T3 thread: the override is Jacobus's, run from his own terminal");
  }
}

/** The critical-only refusal. Pure. */
function overUsageRefusal(gate: { usedPercent: number; resetsAt: string; provider?: PacingProvider }, ref: string, verb: "dispatched" | "sent back"): AppError {
  return new AppError(
    `not ${verb}: ${criticalOnlyLine(gate)} ${ref} is not critical. Nothing was ${verb === "dispatched" ? "queued" : "changed"}. ` +
      `Wait for the reset, raise it to critical if it is a production bug hurting users now, ` +
      `or (Jacobus, from his own terminal) override with --over-usage '<why>'`,
  );
}

/**
 * The send-back half of the critical-only line. A send-back continues work already in flight, so it is
 * never pace-gated. Throws, naming the usage and the reset, when the line holds and the ticket is not critical and
 * no override was given. An unknown usage warns once and passes. Returns the `--over-usage` reason, which the
 * caller puts on the Decisions trail once nothing else refuses (like `--no-check`, it is recorded whenever given),
 * else null. `critical` is asked only when the line holds and no override was given.
 */
export async function refuseOverUsage(
  opts: { ref: string; critical: () => Promise<boolean>; overUsage?: string | null | undefined; verb: "sent back"; now?: Date | undefined },
): Promise<string | null> {
  const why = opts.overUsage ?? null;
  checkOverUsageFlag(why);
  const gate = criticalOnlyGate(opts.now ?? new Date());
  if (gate.unknown) {
    warnUsageUnknownOnce(gate.why, false);
    return why;
  }
  if (!gate.active || why || (await opts.critical())) return why;
  throw overUsageRefusal(gate, opts.ref, opts.verb);
}

/** A send-back is never pace-gated, so `--no-pace` on one is a usage error. */
export function refuseNoPaceOnSendBack(noPace: string | null | undefined): void {
  if (noPace !== undefined && noPace !== null) throw new UsageError("--no-pace does not apply to a send-back");
}

/**
 * The dispatch gate: `ob spinoff <ref>`, `ob spinoff queue <ref>` and a re-dispatch. First the critical-only
 * line, unchanged: past 98% only a critical ticket, or `--over-usage`, passes, and that line decides
 * alone. Below it, while usage is more than 10 points ahead of the weekday share of the week gone, a ticket
 * whose effective priority (what `ob show` prints) is medium, low or none is refused unless `--no-pace` gives
 * a reason. An unknown usage warns once and passes. Returns both reasons, each recorded on the Decisions trail
 * whenever given. `critical` and `priority` are asked only when their line holds and no override was given.
 */
export async function refuseDispatchOverUsage(opts: {
  ref: string;
  critical: () => Promise<boolean>;
  priority: () => Promise<string | null>;
  overUsage?: string | null | undefined;
  noPace?: string | null | undefined;
  now?: Date | undefined;
}): Promise<{ overUsage: string | null; noPace: string | null }> {
  const overUsage = opts.overUsage ?? null;
  const noPace = opts.noPace ?? null;
  checkOverUsageFlag(overUsage);
  if (noPace !== null && noPace.trim() === "") throw new UsageError("--no-pace needs a reason: --no-pace '<why>'");
  const now = opts.now ?? new Date();
  const read = readUsage(now, undefined, pacingSource());
  const gate = criticalOf(read, now);
  if (gate.unknown) {
    warnUsageUnknownOnce(gate.why, true);
    return { overUsage, noPace };
  }
  if (gate.active) {
    if (overUsage || (await opts.critical())) return { overUsage, noPace };
    throw overUsageRefusal(gate, opts.ref, "dispatched");
  }
  const pace = paceOf(read, now);
  if (pace.unknown || !pace.ahead || noPace) return { overUsage, noPace };
  const priority = (await opts.priority()) ?? "none";
  if (PACE_ALLOWED.has(priority)) return { overUsage, noPace };
  throw new AppError(paceRefusal(pace, opts.ref, priority));
}

/** The trail words for an override, like `check → no-check`. */
export const OVER_USAGE_FROM = "usage";
export const OVER_USAGE_TO = "over-usage";
/** The trail words for `--no-pace`. */
export const NO_PACE_FROM = "pace";
export const NO_PACE_TO = "no-pace";

/**
 * `ob next` under the lines. Past 98%, only critical items; below it, while usage is ahead of the week,
 * only critical, urgent, flake and high items by effective priority. The one line saying why goes first (stdout
 * for a human, stderr for `--json` and `-q`, so machine output stays clean). An unknown usage warns once on
 * stderr and leaves the list whole.
 */
export function criticalOnlyNext<T extends { priority: string | null; effective_priority: string }>(items: T[], mode: Mode, now: Date = new Date()): T[] {
  const say = (line: string): void => {
    if (mode === "human" || mode === "table") print(line);
    else process.stderr.write(`${line}\n`);
  };
  const read = readUsage(now, undefined, pacingSource());
  const gate = criticalOf(read, now);
  if (gate.unknown) {
    warnUsageUnknownOnce(gate.why, true);
    return items;
  }
  if (gate.active) {
    say(criticalOnlyLine(gate));
    return items.filter((i) => i.priority === "critical");
  }
  const pace = paceOf(read, now);
  if (pace.unknown || !pace.ahead) return items;
  say(paceLine(pace));
  return items.filter((i) => PACE_ALLOWED.has(i.effective_priority));
}
