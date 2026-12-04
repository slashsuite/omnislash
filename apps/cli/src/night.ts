// The good-night lock (skills/ob-good-night). While it is on, ob refuses the commands that start or land work
// (`close`, `deploy run`, `spinoff drain`, `spinoff queue <ref>`, `spinoff <ref>`) until its end time, on every
// machine: the lock is a `night_lock` row in the store (served as `GET /night` to API clients), so a lock started
// on the laptop holds a builder on a server too. `~/.cache/ob-good-night` is this machine's mirror of it for older
// readers: `ob night start` writes it and `ob night end --urgent` deletes it, and nothing else touches it.
//
// Everything that reads or writes the row goes through this module, so the local command, the API handlers and the
// guards cannot disagree about what "locked" means.
import type { Database } from "bun:sqlite";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { eq } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import type { RemoteExec } from "./remote.ts";
import { decide } from "./overnight.ts";
import { nightLockedUntil, nightLockPath } from "./role-deliver.ts";
import { spinoffEnqueueRef } from "../../../platform/cli-coord/src/commands/spinoff.ts";

/** The lock's owner. One user today; the column is there so a lock can move per user without a migration. */
const NIGHT_USER = "owner";

/** The default end of a night, local wall time. */
export const DEFAULT_UNTIL = "07:00";

export interface NightLock {
  user: string;
  /** UTC ISO. */
  until: string;
  started_at: string;
  started_host: string;
}

/** A read of the shared lock. `recorded` is true when the store holds a row for the user at all, even an ended or expired one. */
export interface NightRead {
  lock: NightLock | null;
  recorded: boolean;
}

export interface NightStartResult {
  lock: NightLock;
  /** The end time this start replaced, set only when a lock was on and moved later. */
  replaced_until: string | null;
}

export interface NightEndResult {
  ended: boolean;
  lock_was: NightLock | null;
}

type Db = Database | Store;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type NightRow = { user: string; until_at: string; started_at: string; started_host: string; ended_at: string | null; end_reason: string | null };

function asLock(row: NightRow): NightLock {
  return { user: row.user, until: row.until_at, started_at: row.started_at, started_host: row.started_host };
}

function lockOf(row: NightRow | undefined, now: Date): NightLock | null {
  if (!row || row.ended_at !== null) return null;
  const until = Date.parse(row.until_at);
  if (!Number.isFinite(until) || until <= now.getTime()) return null;
  return asLock(row);
}

async function nightRow(s: Store): Promise<NightRow | undefined> {
  const rows = await s.q.select().from(s.t.nightLock).where(eq(s.t.nightLock.user, NIGHT_USER)).limit(1);
  return rows[0] as NightRow | undefined;
}

/** The shared lock as of `now`: null when there is no row, it was ended early, or its end time is past. Writes nothing. */
export async function readNightLock(db: Db, now: Date = new Date()): Promise<NightRead> {
  const row = await nightRow(asStore(db));
  return { lock: lockOf(row, now), recorded: row !== undefined };
}

/**
 * Start the lock, or move a lock that is on to a later end. A lock that is on never moves earlier: that is what
 * `ob night end --urgent` is for, so an earlier `until` is refused and nothing is written.
 */
export async function startNight(db: Db, input: { until: string; host: string; now?: Date }): Promise<NightStartResult> {
  const now = input.now ?? new Date();
  const until = Date.parse(input.until);
  if (!Number.isFinite(until)) throw new UsageError(`night start needs an ISO end time, got '${input.until}'`);
  if (until <= now.getTime()) throw new UsageError(`night start needs an end time in the future, got '${input.until}'`);
  const host = input.host.trim();
  if (!host) throw new UsageError("night start needs the host that starts it");
  const untilIso = new Date(until).toISOString();
  const s = asStore(db);
  return s.txn("night start", async (tx) => {
    const current = lockOf(await nightRow(tx), now);
    if (current && until <= Date.parse(current.until)) {
      // The end goes out as ISO, not a wall time: this may run on the API host, and `runNight` prints it in the
      // reader's own timezone, as `night status` does.
      throw new AppError(
        `good night already runs until ${current.until}; it can only move later. End it early with: ob night end --urgent "<why>"`,
      );
    }
    const row = { user: NIGHT_USER, until_at: untilIso, started_at: current ? current.started_at : now.toISOString(), started_host: current ? current.started_host : host, ended_at: null, end_reason: null };
    await tx.q
      .insert(tx.t.nightLock)
      .values(row)
      .onConflictDoUpdate({ target: tx.t.nightLock.user, set: { until_at: row.until_at, started_at: row.started_at, started_host: row.started_host, ended_at: null, end_reason: null } });
    return { lock: asLock(row), replaced_until: current ? current.until : null };
  });
}

/**
 * End the lock early. Not locked: nothing to end, nothing written. Locked with no `why`: refused. Locked with a why:
 * the row is marked ended and the why goes on the Decisions trail of `project`, both in one transaction, so a
 * refused decision (an unknown project) leaves the lock on.
 */
export async function endNight(db: Db, input: { why?: string | null; project?: string | null; now?: Date }): Promise<NightEndResult> {
  const now = input.now ?? new Date();
  if (input.why !== undefined && input.why !== null && input.why.trim() === "") {
    throw new UsageError('night end --urgent needs the reason: ob night end --urgent "<why>"');
  }
  const s = asStore(db);
  return s.txn("night end", async (tx) => {
    const lock = lockOf(await nightRow(tx), now);
    if (!lock) return { ended: false, lock_was: null };
    if (input.why === undefined || input.why === null) {
      throw new AppError(`good night runs until ${lock.until}. End it early with: ob night end --urgent "<why>"`);
    }
    const project = input.project?.trim();
    if (!project) throw new UsageError("night end --urgent records the reason on a project's Decisions trail; pass --project <name>");
    const why = input.why.trim();
    await tx.q.update(tx.t.nightLock).set({ ended_at: now.toISOString(), end_reason: why }).where(eq(tx.t.nightLock.user, NIGHT_USER));
    await decide(tx, {
      title: "Good night ended early",
      what: `ended the good-night lock at ${now.toISOString()}; it ran until ${lock.until}`,
      why,
      project,
    });
    return { ended: true, lock_was: lock };
  });
}

/** The next moment after `now` whose local wall time is `hhmm` (24 hour `HH:MM`), as UTC ISO. Equal to now is tomorrow. Pure. */
export function nextUntil(hhmm: string, now: Date = new Date()): string {
  const m = HHMM.exec(hhmm);
  if (!m) throw new UsageError(`--until takes a 24 hour time HH:MM (00:00 to 23:59), got '${hhmm}'`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  const at = new Date(now.getTime());
  at.setHours(h, min, 0, 0);
  if (at.getTime() <= now.getTime()) {
    // Move the date first and set the wall time again, so a DST change in between lands on the same wall time.
    at.setDate(at.getDate() + 1);
    at.setHours(h, min, 0, 0);
  }
  return at.toISOString();
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The end time as the reader sees it: `HH:MM` in the local timezone, `ddd HH:MM` when it is not today. Pure. */
export function nightTime(until: string, now: Date = new Date()): string {
  const at = new Date(until);
  const hhmm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return sameDay ? hhmm : `${DAYS[at.getDay()]} ${hhmm}`;
}

/** The line `ob status`, `ob next` and `ob night` open with while the lock is on. Pure. */
export function nightLine(lock: Pick<NightLock, "until">, now: Date = new Date()): string {
  return `Good night is on until ${nightTime(lock.until, now)}. Go to sleep.`;
}

/**
 * The lock for a status line: the lock, null when off, undefined when it could not be read. `ob status` and `ob next`
 * print nothing extra on a failed read, so this never throws.
 */
export async function nightLockForLine(read: () => Promise<NightRead>): Promise<NightLock | null | undefined> {
  try {
    return (await read()).lock;
  } catch {
    return undefined;
  }
}

/** The words of a guarded command, for the refusal; null for a command the lock does not refuse. Pure. */
function guardedWords(command: string, args: string[]): string | null {
  if (command === "close") return "close";
  if (command === "deploy" && args[0] === "run") return "deploy run";
  if (command === "spinoff") {
    if (args[0] === "drain") return "spinoff drain";
    if (spinoffEnqueueRef(command, args) !== null) return args[0] === "queue" ? "spinoff queue" : "spinoff";
  }
  return null;
}

/** Whether the lock refuses this command: `close`, `deploy run`, `spinoff drain`, `spinoff queue <ref>` and `spinoff <ref>`. Pure. */
export function guardedCommand(command: string, args: string[]): boolean {
  return guardedWords(command, args) !== null;
}

/** The refusal for this command under `lock`, or null when it runs. Pure. */
export function nightRefusal(command: string, args: string[], lock: Pick<NightLock, "until"> | null, now: Date = new Date()): string | null {
  if (!lock) return null;
  const words = guardedWords(command, args);
  if (words === null) return null;
  return `ob ${words} is off for the night. Good night is on until ${nightTime(lock.until, now)}. Go to sleep, or end it with: ob night end --urgent "<why>"`;
}

/**
 * The warning a failed read prints; the command it guards goes on. One line: an API that has no `/night` route
 * answers with its whole route list, and that list is no use in a warning.
 */
export function nightReadWarning(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return `warning: could not read the good-night lock: ${message.split("\n")[0]}`;
}

/**
 * The guard every dispatch path runs before a command: for a guarded command only, read the lock and throw an
 * AppError (exit 1) with the refusal when it is on. A read that fails warns through `warn` and lets the command
 * run: an outage must never block urgent work. `read` returns the end time, or null when unlocked.
 */
export async function refuseAtNight(
  command: string,
  args: string[],
  read: () => Promise<string | null>,
  warn: (line: string) => void,
  now: () => Date = () => new Date(),
): Promise<void> {
  if (!guardedCommand(command, args)) return;
  let until: string | null;
  try {
    until = await read();
  } catch (e) {
    warn(nightReadWarning(e));
    return;
  }
  const refusal = nightRefusal(command, args, until === null ? null : { until }, now());
  if (refusal !== null) throw new AppError(refusal);
}

/**
 * The guard for a guarded command on a `remote_host` client, the whole-argv and the split dispatch alike. The server
 * is asked first (`ob night status --json` over `exec`), so neither a stale replica nor a stale file here decides.
 * When the server cannot answer, the replica's row decides when it holds one (an early end included, so a stale file
 * here cannot refuse), and with no row, no replica on disk or a replica that cannot be read (that warns) this
 * machine's file does: an absent replica is never read as an empty store. The server checks again when it runs.
 */
export async function refuseRemoteAtNight(input: {
  command: string;
  args: string[];
  host: string;
  exec: Pick<RemoteExec, "capture">;
  /** This machine's replica, or null when there is none on disk. Opened only when the server cannot answer. */
  replica: () => Database | null;
  warn: (line: string) => void;
  now?: () => Date;
  home?: string;
}): Promise<void> {
  const now = input.now ?? (() => new Date());
  if (!guardedCommand(input.command, input.args)) return;
  const fresh = serverNightUntil(input.exec, input.host);
  if (fresh !== undefined) {
    await refuseAtNight(input.command, input.args, async () => fresh, input.warn, now);
    return;
  }
  let db: Database | null = null;
  try {
    db = input.replica();
  } catch (e) {
    input.warn(nightReadWarning(e));
  }
  const replica = db;
  try {
    const read = replica ? () => readNightLock(replica, now()) : undefined;
    await refuseAtNight(input.command, input.args, () => tickNightUntil(read, input.warn, now(), input.home), input.warn, now);
  } finally {
    replica?.close();
  }
}

/** The server's lock end, null when it says off, undefined when it cannot be asked or its answer cannot be read. */
function serverNightUntil(exec: Pick<RemoteExec, "capture">, host: string): string | null | undefined {
  try {
    const r = exec.capture(host, ["night", "status", "--json"]);
    if (r.connectionFailed) return undefined;
    const body = JSON.parse(r.stdout) as { locked?: unknown; until?: unknown };
    if (body.locked === true && typeof body.until === "string") return body.until;
    if (body.locked === false) return null;
  } catch {
    // an unreachable or older server: the replica or the file decides
  }
  return undefined;
}

/**
 * The lock as `ob role tick` sees it, read once per tick. The shared row wins when the store holds one for the user,
 * ended or expired included, so a stale file on this machine cannot hold a lock that was ended. With no row, or when
 * the shared read fails (that warns), this machine's file decides. Returns the end time, or null when unlocked.
 */
export async function tickNightUntil(
  read: (() => Promise<NightRead>) | undefined,
  warn: (line: string) => void,
  now: Date = new Date(),
  home?: string,
): Promise<string | null> {
  if (read) {
    try {
      const shared = await read();
      if (shared.recorded) return shared.lock?.until ?? null;
    } catch (e) {
      warn(nightReadWarning(e));
    }
  }
  return nightLockedUntil(now, homeDir(home));
}

function homeDir(home?: string): string {
  return home ?? (process.env.HOME || homedir());
}

/** Write this machine's mirror of the lock (`ob night start` only). */
export function writeNightFile(until: string, home?: string): void {
  const path = nightLockPath(homeDir(home));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${until}\n`);
}

/** Delete this machine's mirror of the lock (`ob night end --urgent` only). */
export function removeNightFile(home?: string): void {
  rmSync(nightLockPath(homeDir(home)), { force: true });
}
