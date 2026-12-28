import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach } from "bun:test";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { openDb } from "../src/db.ts";
import { run, type RunDeps } from "../src/cli.ts";
import type { Database } from "bun:sqlite";
import type { Store } from "../src/db/store.ts";
import { registerProject } from "../src/project.ts";
import { addTeam, getTeam } from "../src/team.ts";

export function freshDbPath(): string {
  return join(tmpdir(), `ob-test-${randomUUID()}.sqlite`);
}

export function freshDb() {
  return openDb(freshDbPath());
}

let migratedTemplate: string | null = null;

/**
 * OB-2023: a fresh, already-migrated SQLite file at `path`, copied from one template this process migrates
 * once. `openDb` on it finds nothing outstanding and returns in about 1ms, where a fresh path runs the whole
 * migration chain (about 40ms idle, measured, and many times that at load 15), so a test that needs several
 * throwaway databases stops paying that chain for each. The template is checkpointed before the copy: a
 * closed handle leaves the schema in its `-wal`, and a copy of the main file alone is an empty database.
 */
export function migratedDbPath(path: string = freshDbPath()): string {
  if (migratedTemplate === null) {
    const template = freshDbPath();
    const db = openDb(template);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    migratedTemplate = template;
  }
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(migratedTemplate, path);
  return path;
}

/** A real temp directory that looks like a git repo (a `.git` marker dir), for tests that need
 *  `--repo` to resolve as an existing local checkout (#61) without shelling out to real git. Named
 *  `<tmp>/ob-repo-<random>/omnislash` so it reads as ob's own repo (OB-1992): every other repo is a clean
 *  repo, with a title-slug branch and no ob in its PR, and the tests that want that use `fakeCleanRepoDir`. */
export function fakeRepoDir(): string {
  return fakeCleanRepoDir("omnislash");
}

/** `fakeRepoDir`, but a clean repo by default (OB-1992): `<tmp>/ob-repo-<random>/widgets`. */
export function fakeCleanRepoDir(name = "widgets"): string {
  const dir = join(mkdtempSync(join(tmpdir(), "ob-repo-")), name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
}

// ── Tests that touch the world: subprocesses and shared machine state (#155) ─────────────────────────
//
// bun's default per-test budget is 5000ms, which is generous for an in-process test and far too tight for
// one that spawns. Five tests failed under parallel-builder load in a single night for that reason alone
// (#148, #152, #155), and this repo is worked with several builders at once, so a quiet machine is the
// exception rather than the rule. The convention these helpers exist to support:
//
//   1. A test that SPAWNS declares it, with `}, spawnBudget(n));` naming how many processes it starts.
//      The cost is then visible in the test rather than discovered as a timeout under load.
//   2. A test that only needs the code path, not the process, injects the seam instead of spawning, and
//      pins that it spawns nothing with `countSpawns`.
//   3. A test that waits on another process's side effect polls with `until` rather than sleeping, and
//      treats a transient failure as not-yet-true.
//   4. A test that reaches a LAUNCHER seams the spawn with `__setAgentSpawn`, and one
//      that asserts the per-variant DEFAULTS reads them through `withDefaultInbox` (#157).

/** Wall-clock a spawn is worth on a busy machine. Measured: bun cold start reached ~4s at load avg 30. */
const PER_SPAWN_MS = 5_000;

/**
 * The per-test timeout for a test that starts `spawns` subprocesses: bun's own 5000ms for the assertions,
 * plus a busy-machine allowance per process. Pass it as bun's per-test timeout (`}, spawnBudget(2));`) so
 * the process cost is declared where the test is written rather than tuned as a magic number after a
 * timeout. Prefer injecting a seam over raising this: a budget makes a spawn affordable, not free.
 */
export function spawnBudget(spawns: number): number {
  return 5_000 + spawns * PER_SPAWN_MS;
}

/**
 * Poll for a condition within a bounded budget. A predicate that THROWS counts as not-yet-true and is
 * retried, because reads that spawn a process fail transiently under parallel load and one such failure
 * used to abort a whole test long before its budget ran out (#148). If the budget expires the last error is
 * rethrown, so a genuinely broken command still fails with its own reason rather than a parse error.
 */
export async function until(predicate: () => boolean, budgetMs: number): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  let lastError: unknown;
  for (;;) {
    try {
      if (predicate()) return true;
      lastError = undefined;
    } catch (e) {
      lastError = e;
    }
    if (Date.now() >= deadline) break;
    await Bun.sleep(200);
  }
  if (lastError !== undefined) throw lastError;
  return false;
}

/**
 * A `ps -A -o pid=,comm=` table for the process probe (#121): one row per `comm` in `running`,
 * plus this test process's own pid, which the probe REQUIRES to be there before it will conclude anything
 * (a table that cannot find the asker cannot be reasoned from). Pass `{ sawSelf: false }` to build the
 * could-not-tell case on purpose.
 *
 * `running` takes exec patterns, since the probe suffix-matches argv[0].
 */
export function psTable(running: string[] = [], opts: { sawSelf?: boolean } = {}): string {
  const rows = running.map((comm, i) => `${90_000 + i} ${comm}`);
  rows.unshift("    1 /sbin/launchd");
  if (opts.sawSelf !== false) rows.push(`${process.pid} ${process.execPath}`);
  return `${rows.join("\n")}\n`;
}
/**
 * Run `fn` and report every subprocess it started, so a test can PIN that a path which injects its seams
 * spawns nothing. This is the regression pin for #155: the panel-turn tests injected the model runner and
 * still paid two real bun startups per test, because the fail-closed egress guard's self-test ran for
 * real, and that only surfaced as a 5002ms timeout once the machine was busy.
 */
export async function countSpawns<T>(fn: () => Promise<T>): Promise<{ result: T; spawned: string[] }> {
  const spawned: string[] = [];
  const realSpawn = Bun.spawn;
  const realSpawnSync = Bun.spawnSync;
  const note = (args: unknown): void => {
    const cmd = Array.isArray(args) ? args : ((args as { cmd?: unknown } | null)?.cmd ?? args);
    spawned.push(Array.isArray(cmd) ? cmd.map(String).join(" ") : String(cmd));
  };
  (Bun as { spawn: unknown }).spawn = (...args: unknown[]) => {
    note(args[0]);
    return (realSpawn as (...a: unknown[]) => unknown)(...args);
  };
  (Bun as { spawnSync: unknown }).spawnSync = (...args: unknown[]) => {
    note(args[0]);
    return (realSpawnSync as (...a: unknown[]) => unknown)(...args);
  };
  try {
    return { result: await fn(), spawned };
  } finally {
    (Bun as { spawn: unknown }).spawn = realSpawn;
    (Bun as { spawnSync: unknown }).spawnSync = realSpawnSync;
  }
}

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

// Bun can start the next test while a timed-out command is still unwinding.
// Route writes by async context and restore shared globals only after the last call.
type Capture = { dbPath: string; out: string; err: string };
const captures = new AsyncLocalStorage<Capture>();
const active = new Set<Capture>();
let restoreGlobals: () => void;

function installCapture() {
  const log = console.log;
  const write = process.stderr.write;
  const db = process.env.OMNISLASH_DB;
  const frontier = process.env.OMNISLASH_DISABLE_FRONTIER;
  // Keep status offline even when the suite runs from a checkout with wayfinder/.
  process.env.OMNISLASH_DISABLE_FRONTIER = "1";
  console.log = (...args: unknown[]) => {
    const capture = captures.getStore();
    if (!capture) return log(...args);
    capture.out += args.join(" ") + "\n";
  };
  process.stderr.write = (...args: unknown[]) => {
    const capture = captures.getStore();
    if (!capture) return Reflect.apply(write, process.stderr, args);
    capture.err += args[0];
    return true;
  };
  return () => {
    console.log = log;
    process.stderr.write = write;
    if (db === undefined) delete process.env.OMNISLASH_DB;
    else process.env.OMNISLASH_DB = db;
    if (frontier === undefined) delete process.env.OMNISLASH_DISABLE_FRONTIER;
    else process.env.OMNISLASH_DISABLE_FRONTIER = frontier;
  };
}

export async function runCli(dbPath: string, args: string[], deps: RunDeps = {}): Promise<CliResult> {
  if (!active.size) restoreGlobals = installCapture();
  const capture = { dbPath, out: "", err: "" };
  active.add(capture);
  process.env.OMNISLASH_DB = dbPath;
  try {
    const code = await captures.run(capture, () => run(args, deps));
    return { code, out: capture.out, err: capture.err };
  } finally {
    active.delete(capture);
    const latest = [...active].at(-1);
    if (latest) process.env.OMNISLASH_DB = latest.dbPath;
    else restoreGlobals();
  }
}

/**
 * OB-2255: put `itemId` (when given) in project `omnislash` of team `omnislash`, so a handoff note for a row serving that
 * item routes to the team's thread. The team and the project are made once; an item id that is not an item is
 * made one, with that id, so a row that records it resolves. Plain SQL: this is fixture state, not app code.
 */
export function omnislashTeamFor(db: ReturnType<typeof openDb>, itemId?: string): void {
  const at = "2026-11-17T00:00:00Z";
  db.query("INSERT INTO project_group (name, created_at) VALUES ('omnislash', ?) ON CONFLICT DO NOTHING").run(at);
  db.query("INSERT INTO project (id, name, kind, created_at, group_name) VALUES ('omnislash', 'omnislash', 'side', ?, 'omnislash') ON CONFLICT DO NOTHING").run(at);
  if (itemId === undefined) return;
  db.query("INSERT INTO item (id, type, title, status, created_at, updated_at) VALUES (?, 'task', ?, 'open', ?, ?) ON CONFLICT DO NOTHING").run(itemId, `item ${itemId}`, at, at);
  db.query("UPDATE item SET project_id = 'omnislash' WHERE id = ?").run(itemId);
}

/** Sets (or, with undefined, clears) env vars before each test in the enclosing describe and puts them back after. */
export function useEnv(vars: Record<string, string | undefined>): void {
  const prev: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [k, v] of Object.entries(vars)) {
      prev[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

/** The team a test's projects join: a project always belongs to a team. */
export const TEST_TEAM = "crew";

/** Make `team` when it is not there yet. */
export async function ensureTestTeam(db: Database | Store, team: string = TEST_TEAM): Promise<void> {
  if (!(await getTeam(db, team))) await addTeam(db, { name: team });
}

/** `registerProject` into `opts.team` (default `TEST_TEAM`), making the team first when needed. */
export async function registerTestProject(
  db: Database | Store,
  opts: Omit<Parameters<typeof registerProject>[1], "team"> & { team?: string },
): ReturnType<typeof registerProject> {
  const team = opts.team ?? TEST_TEAM;
  await ensureTestTeam(db, team);
  return registerProject(db, { ...opts, team });
}

/**
 * `ob project add <name> <rest> --team TEST_TEAM` through any runner, after `ob t3 team add TEST_TEAM` (an idempotent
 * re-add), so the team is there. A `--team <t>` in `rest` names another team, made the same way. Returns the project add's result.
 */
export async function addProject<R>(run: (args: string[]) => Promise<R>, name: string, ...rest: string[]): Promise<R> {
  const at = rest.indexOf("--team");
  const team = at >= 0 ? rest[at + 1]! : TEST_TEAM;
  const others = at >= 0 ? [...rest.slice(0, at), ...rest.slice(at + 2)] : rest;
  await run(["t3", "team", "add", team]);
  return run(["project", "add", name, ...others, "--team", team]);
}
