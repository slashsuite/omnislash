// `ob spinoff sweep`: delete every git worktree that no live work holds, in every project with a checkout here.
//
// The spinoff row decides, never git: a dirty or unpushed worktree goes like any other, with its local branch, and
// nothing is stashed, pushed or copied. `decideWorktree` is the whole choice, pure over facts read in bulk; the runner
// reads those facts again before each delete. Any read that fails deletes nothing (or nothing more).
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { AppError, UsageError } from "../../../apps/cli/src/errors.ts";
import { print } from "../../../apps/cli/src/output.ts";
import { projectStatusOf } from "../../../apps/cli/src/project-status.ts";
import type { Project } from "../../../apps/cli/src/project.ts";
import { canonicalPath, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { inside, settledWaiting, worktreeThreads, type BoundThread, type ThreadFacts } from "../../../apps/cli/src/t3/worktree-threads.ts";
import { defineSeam } from "../../../apps/cli/src/test-seams.ts";
import { worktreeKeyOf, worktreePath } from "./commands/spinoff.ts";
import { checkLive, type LiveRow, type SpinoffLive } from "./spinoff-live.ts";
import { spinoffStatusWord } from "./spinoff-vocab.ts";

// --- the choice --------------------------------------------------------------

export interface SweepWorktree {
  /** Canonical. */
  path: string;
  /** As git lists it: what git is told to remove. */
  listed: string;
  /** Null on a detached head. */
  branch: string | null;
  /** On a detached head, the branch a rebase or bisect will go back to. It matches a row; it is never deleted. */
  midway: string | null;
  isMain: boolean;
  /** The lock's reason (`""` when it has none), or null when it is not locked. */
  locked: string | null;
  /** The folder's own path is a symlink, so a delete would empty what it points at. */
  symlink: boolean;
  /** The main checkout's canonical path, which names the repo. */
  repo: string;
}

/** The pull request of a handed-off row: only `merged` and `closed` end its hold. */
export type PrState = "open" | "merged" | "closed" | "none" | "unreadable";

/** A live row with its paths resolved on this machine. */
export interface SweepRowFact extends Omit<LiveRow, "repo" | "worktree"> {
  /** The main checkout of its repo, or null when it is no repo known here: its branch alone then matches. */
  repo: string | null;
  /** Where its worktree is, or could be when the row gives no full path. */
  places: string[];
  /** Read for a handed-off row only. */
  pr: PrState;
}

/** Every path in here is canonical. */
export interface SweepFacts {
  cwd: string;
  /** The checkouts the projects are configured with, never deleted. */
  checkouts: string[];
  rows: SweepRowFact[];
  threads: BoundThread[];
  leases: Array<{ path: string; holder: string | null; expired: boolean }>;
  processes: Array<{ pid: number; paths: string[] }>;
}

export type KeepRule = "main" | "checkout" | "cwd" | "symlink" | "locked" | "row" | "thread" | "lease" | "process" | "contains";
export type SweepDecision = { keep: KeepRule; reason: string } | { keep: null; reason: string };

function ownsWorktree(row: SweepRowFact, wt: SweepWorktree): boolean {
  if (row.places.some((p) => inside(wt.path, p))) return true;
  const branch = wt.branch ?? wt.midway;
  return branch !== null && row.branch === branch && (row.repo === null || row.repo === wt.repo);
}

/** Keep one worktree, and why, or delete it. Pure. */
export function decideWorktree(wt: SweepWorktree, facts: SweepFacts): SweepDecision {
  if (wt.isMain) return { keep: "main", reason: "the main checkout" };
  if (facts.checkouts.some((c) => inside(wt.path, c))) return { keep: "checkout", reason: "a project's configured checkout" };
  if (inside(wt.path, facts.cwd)) return { keep: "cwd", reason: "this command runs from it" };
  if (wt.symlink) return { keep: "symlink", reason: "its path is a symlink, and a delete would reach what it points at" };
  if (wt.locked !== null) return { keep: "locked", reason: `locked with git worktree lock${wt.locked ? `: ${wt.locked}` : ""}` };
  const rows = facts.rows.filter((r) => ownsWorktree(r, wt));
  const over = (r: SweepRowFact) => r.status === "ready-for-gate" && (r.pr === "merged" || r.pr === "closed");
  const live = rows.find((r) => !over(r));
  if (live) {
    const pr = live.status !== "ready-for-gate" ? "" : live.pr === "open" ? ", its PR is open" : live.pr === "none" ? ", no PR found since its handoff" : ", its PR could not be read";
    return {
      keep: "row",
      reason: `spinoff #${live.id} ${live.ticket_ref} is ${spinoffStatusWord(live.status)}${pr} (if it is over: ob spinoff reconcile, or ob spinoff abandon ${live.ticket_ref})`,
    };
  }
  const thread = facts.threads.find((t) => t.hold !== null && inside(wt.path, t.path));
  if (thread) return { keep: "thread", reason: `T3 thread ${thread.threadId} "${thread.title}": ${thread.hold}` };
  const lease = facts.leases.find((l) => !l.expired && inside(wt.path, l.path));
  if (lease) return { keep: "lease", reason: `leased to ${lease.holder ?? "someone"}` };
  const proc = facts.processes.find((p) => p.paths.some((at) => inside(wt.path, at)));
  if (proc) return { keep: "process", reason: `process ${proc.pid} runs in it` };
  const done = rows[0];
  return { keep: null, reason: done ? `spinoff #${done.id} ${done.ticket_ref} is handed-off and its PR is ${done.pr}` : "no live spinoff row" };
}

/**
 * One decision per worktree, in order. A worktree with a kept one inside it is kept too, whichever repo the inner one
 * is of, because deleting the outer folder would delete both. A repo that is not `swept` keeps all of its own. Pure.
 */
export function planSweep(worktrees: SweepWorktree[], facts: SweepFacts, swept: (repo: string) => boolean = () => true): SweepDecision[] {
  const plan = worktrees.map((wt) => decideWorktree(wt, facts));
  const kept = worktrees.filter((wt, i) => plan[i]!.keep !== null || !swept(wt.repo));
  return plan.map((d, i) => {
    const inner = d.keep === null ? kept.find((k) => inside(worktrees[i]!.path, k.path)) : undefined;
    return inner ? { keep: "contains", reason: `${inner.path} is inside it and is kept` } : d;
  });
}

// --- what this machine says --------------------------------------------------

interface Ran {
  ok: boolean;
  out: string;
  err: string;
}

/** Run a command. The git variables a hook sets are dropped: they would point `git -C` at another repo. */
async function run(cmd: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<Ran> {
  const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[key];
  try {
    const p = Bun.spawn(cmd, { ...(opts.cwd ? { cwd: opts.cwd } : {}), env, stdin: "ignore", stdout: "pipe", stderr: "pipe", ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { ok: code === 0, out, err: err.trim() || `${cmd[0]} exited ${code}` };
  } catch (e) {
    return { ok: false, out: "", err: (e as Error).message };
  }
}

/** Parse `git worktree list --porcelain -z`. The first record is the main checkout. Pure. */
export function parseWorktrees(z: string): Array<{ path: string; branch: string | null; locked: string | null }> {
  return z.split("\0\0").flatMap((record) => {
    const fields = record.split("\0").filter(Boolean);
    const value = (key: string) => {
      const f = fields.find((x) => x === key || x.startsWith(`${key} `));
      return f === undefined ? null : f.slice(key.length + 1);
    };
    const path = value("worktree");
    return path ? [{ path, branch: value("branch")?.replace(/^refs\/heads\//, "") ?? null, locked: value("locked") }] : [];
  });
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false; // the folder is gone; git still has its record
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

/** Where a `.git` file points, or null when `folder` has none. */
function gitdirOf(folder: string): string | null {
  const to = /^gitdir: (.+)$/.exec(readText(join(folder, ".git")) ?? "")?.[1];
  return to === undefined ? null : resolve(folder, to);
}

function midwayBranch(folder: string): string | null {
  const admin = gitdirOf(folder);
  if (admin === null) return null;
  const name = ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"].map((f) => readText(join(admin, f))).find(Boolean);
  return name?.replace(/^refs\/heads\//, "") ?? null;
}

async function listWorktrees(checkout: string): Promise<SweepWorktree[]> {
  const r = await run(["git", "-C", checkout, "worktree", "list", "--porcelain", "-z"]);
  const found = r.ok ? parseWorktrees(r.out) : [];
  if (found.length === 0) throw new AppError(`could not list the worktrees of ${checkout}: ${r.ok ? "git listed none" : r.err}`);
  const repo = canonicalPath(found[0]!.path);
  return found.map((w, i) => ({ path: canonicalPath(w.path), listed: w.path, branch: w.branch, midway: w.branch === null ? midwayBranch(w.path) : null, isMain: i === 0, locked: w.locked, symlink: isSymlink(w.path), repo }));
}

export type ProcessTable = Array<{ pid: number; paths: string[] }>;

/** Each process's working folder and executable, or null when the table cannot be trusted: ob itself must be in it. */
async function readProcesses(): Promise<ProcessTable | null> {
  const table: ProcessTable = [];
  if (process.platform === "linux") {
    let pids: string[];
    try {
      pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d));
    } catch {
      return null;
    }
    for (const pid of pids) {
      const paths = ["cwd", "exe"].flatMap((link) => {
        try {
          return [readlinkSync(`/proc/${pid}/${link}`)];
        } catch {
          return []; // it ended, or it is another user's
        }
      });
      if (paths.length > 0) table.push({ pid: Number(pid), paths });
    }
  } else {
    // lsof exits 1 when some process could not be read, so its own-pid line is the test, not its exit code.
    const r = await run(["lsof", "-w", "-n", "-P", "-d", "cwd,txt", "-Fpn"], { timeoutMs: 30_000 });
    for (const line of r.out.split("\n")) {
      if (line.startsWith("p")) table.push({ pid: Number(line.slice(1)), paths: [] });
      else if (line.startsWith("n/")) table.at(-1)?.paths.push(line.slice(1));
    }
  }
  return table.some((p) => p.pid === process.pid && p.paths.length > 0) ? table : null;
}

const processSeam = defineSeam<() => Promise<ProcessTable | null>>("cli-coord/worktree-sweep.processes", readProcesses);
/** Test seam: swap the process table; returns a restore fn. */
export function __setSweepProcesses(fn: () => Promise<ProcessTable | null>): () => void {
  return processSeam.set(fn);
}

/** One pull request, as `gh pr list` gives it. */
export interface SweepPr {
  state: string;
  headRefName: string;
  isCrossRepository: boolean;
  closedAt: string | null;
}

const PR_READ_TIMEOUT_MS = 20_000;

/** A repo's newest 200 pull requests in one `gh` call, or null when they cannot be read. */
async function readPrs(checkout: string): Promise<SweepPr[] | null> {
  if (process.env.OB_GITHUB_PR_READ === "off") return null;
  const r = await run(["gh", "pr", "list", "--state", "all", "--limit", "200", "--json", "state,headRefName,isCrossRepository,closedAt"], { cwd: checkout, timeoutMs: PR_READ_TIMEOUT_MS });
  if (!r.ok) return null;
  try {
    const prs: unknown = JSON.parse(r.out);
    return Array.isArray(prs) ? (prs as SweepPr[]) : null;
  } catch {
    return null;
  }
}

const prSeam = defineSeam<(checkout: string) => Promise<SweepPr[] | null>>("cli-coord/worktree-sweep.prs", readPrs);
/** Test seam: swap the pull request read; returns a restore fn. */
export function __setSweepPrs(fn: (checkout: string) => Promise<SweepPr[] | null>): () => void {
  return prSeam.set(fn);
}

/**
 * The state of a handed-off row's pull request. An open one wins. A merged or closed one counts only when it ended
 * after the latest handoff: one closed before a send-back, or on a reused branch name, ends nothing. Pure.
 */
export function prStateFor(row: Pick<LiveRow, "branch" | "handed_off_at">, prs: SweepPr[] | null): PrState {
  if (prs === null) return "unreadable";
  const mine = prs.filter((p) => p.headRefName === row.branch && !p.isCrossRepository);
  if (mine.some((p) => p.state !== "MERGED" && p.state !== "CLOSED")) return "open";
  const handedOff = Date.parse(row.handed_off_at ?? "");
  const ended = mine.filter((p) => Date.parse(p.closedAt ?? "") > handedOff);
  return ended.some((p) => p.state === "MERGED") ? "merged" : ended.length > 0 ? "closed" : "none";
}

// --- the runner --------------------------------------------------------------

/** One place that holds rows: the local store, or one API server. */
export interface SweepSource {
  /** Named in an error: `the local store`, `home (https://...)`. */
  label: string;
  /** Whether its projects are swept. Its rows are read either way. */
  swept: boolean;
  live(): Promise<SpinoffLive>;
  projects(): Promise<Array<Pick<Project, "id" | "name" | "git_remote" | "key" | "status">>>;
  /** `repo_checkouts`. */
  checkouts(): Promise<Record<string, string>>;
  /** Release a lease that has expired; false when another holder's is live. */
  releaseExpired(resource: string): Promise<boolean>;
  /** Null when done, else the failure. */
  agentDone(id: string): Promise<string | null>;
}

export interface SweepOptions {
  sources: SweepSource[];
  t3: () => Promise<T3Seam>;
  cwd: string;
  project?: string | undefined;
  dryRun?: boolean;
  home?: string;
}

interface SweepLine {
  project: string;
  /** The main checkout, which a project's own line is matched by: two servers can have a project of one id. */
  checkout: string;
  path: string;
  branch: string | null;
}

export interface WorktreeSweepReport {
  dry_run: boolean;
  projects: Array<{ project: string; checkout: string; removed: number; kept: number; failed: number }>;
  removed: Array<SweepLine & { reason: string; branch_deleted: boolean; warnings: string[] }>;
  kept: Array<SweepLine & { rule: KeepRule; reason: string }>;
  failed: Array<SweepLine & { error: string }>;
}

/** A repo on this machine: one main checkout, however many projects share it. */
interface SweepRepo {
  main: string;
  projects: string[];
  swept: boolean;
  /** Every name a row may call it by, lower case. */
  names: Set<string>;
  /** Every path its checkout is called by, as written: a launch puts a worktree at `<one of these>.<key>`. */
  bases: Set<string>;
  worktrees: SweepWorktree[];
  /** Why git could not list it again; `worktrees` is then the last answer. */
  error: string | null;
}

const lastSegment = (s: string) => s.split(/[/:]/).filter(Boolean).at(-1)?.replace(/\.git$/, "") ?? s;

async function reading<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    throw new AppError(`could not read ${what}: ${(e as Error).message}`);
  }
}

interface Found {
  repos: SweepRepo[];
  checkouts: string[];
  /** A swept checkout git could not list. The other projects are still swept. */
  broken: Array<{ project: string; checkout: string; error: string }>;
  /** Some checkout here could not be listed, swept or not, so a worktree can exist that is in no list. */
  unlisted: boolean;
}

/** Every repo with a checkout here, across all sources, and the configured checkouts. */
async function findRepos(opts: SweepOptions): Promise<Found> {
  const home = opts.home ?? (process.env.HOME || homedir());
  const read = await Promise.all(
    opts.sources.map(async (source) => ({
      source,
      projects: await reading(`the projects of ${source.label}`, () => source.projects()),
      map: await reading(`the checkouts of ${source.label}`, () => source.checkouts()),
    })),
  );
  const want = opts.project?.toLowerCase();
  const isGit = (p: string | undefined): p is string => !!p && existsSync(join(p, ".git"));
  const found: Array<{ project: string | null; checkout: string; swept: boolean; names: string[] }> = [];
  // Protected whether or not a .git is there: a checkout that lost its .git file is still a checkout.
  const checkouts = new Set<string>();
  let unlisted = false;
  const protect = (path: string) => {
    if (!path.trim()) return;
    checkouts.add(canonicalPath(path));
    unlisted ||= !isGit(path) && existsSync(path);
  };
  let known = false;
  for (const { source, projects, map } of read) {
    for (const path of Object.values(map)) protect(path);
    for (const p of projects) {
      // As `ob project list`: an archived project is swept only when it is named.
      const asked = want === undefined ? projectStatusOf(p) !== "archived" : [p.id, p.name, p.key].some((n) => n?.toLowerCase() === want);
      if (want !== undefined && asked && source.swept) known = true;
      const names = [...new Set([p.id, p.name, ...(p.git_remote ? [lastSegment(p.git_remote)] : [])])];
      const guesses = names.map((n) => join(home, "dev", n));
      const checkout = [...names.map((n) => map[n]), ...guesses].find(isGit);
      for (const path of checkout ? [checkout] : guesses) protect(path);
      if (!checkout) continue;
      found.push({ project: p.id, checkout, swept: asked && source.swept, names });
    }
  }
  // A configured checkout no project resolves to is listed too, never swept: its worktrees can be inside a doomed one.
  for (const checkout of read.flatMap((r) => Object.values(r.map)).filter(isGit)) {
    if (!found.some((f) => f.checkout === checkout)) found.push({ project: null, checkout, swept: false, names: [] });
  }
  if (want !== undefined && !known) throw new AppError(`no project '${opts.project}' (see \`ob project list\`)`);
  if (want !== undefined && !found.some((f) => f.swept)) throw new AppError(`project '${opts.project}' has no checkout on this machine`);
  const lists = await Promise.all(found.map((f) => listWorktrees(f.checkout).catch((e: unknown) => (e as Error).message)));
  const repos = new Map<string, SweepRepo>();
  const broken: Found["broken"] = [];
  found.forEach((f, i) => {
    const worktrees = lists[i]!;
    if (typeof worktrees === "string") {
      unlisted = true;
      if (f.project !== null && f.swept && !broken.some((b) => b.checkout === f.checkout)) broken.push({ project: f.project, checkout: f.checkout, error: worktrees });
      return;
    }
    const main = worktrees[0]!.repo;
    const repo = repos.get(main) ?? { main, projects: [], swept: false, names: new Set([basename(main).toLowerCase()]), bases: new Set([main]), worktrees, error: null };
    if (f.project !== null && !repo.projects.includes(f.project)) repo.projects.push(f.project);
    repo.swept ||= f.swept;
    for (const n of [...f.names, basename(f.checkout)]) repo.names.add(n.toLowerCase());
    repo.bases.add(f.checkout.replace(/\/+$/, ""));
    repos.set(main, repo);
  });
  // A row can also name its repo by a `repo_checkouts` key that no project is called.
  for (const [key, path] of read.flatMap((r) => Object.entries(r.map))) {
    const at = canonicalPath(path);
    for (const r of repos.values()) {
      if (!r.worktrees.some((w) => w.path === at)) continue;
      r.names.add(lastSegment(key).toLowerCase());
      r.bases.add(path.replace(/\/+$/, ""));
    }
  }
  return { repos: [...repos.values()], checkouts: [...checkouts], broken, unlisted };
}

function repoOfRow(row: LiveRow, repos: SweepRepo[]): string | null {
  if (isAbsolute(row.repo)) {
    const at = canonicalPath(row.repo);
    const byPath = repos.find((r) => r.worktrees.some((w) => w.path === at));
    if (byPath) return byPath.main;
  }
  const name = lastSegment(row.repo).toLowerCase();
  const named = repos.filter((r) => r.names.has(name));
  // Two repos of one name cannot be told apart: the row then keeps its branch in either.
  return named.length === 1 ? named[0]!.main : null;
}

/**
 * The paths a lease, an agent or a row can mean by `raw`. A full path is itself. A short name is every worktree it fits:
 * its folder (`app.b`, or `b` for `app.b`), its branch, or `<a name of the repo>.<branch>`, wherever that branch's worktree is.
 */
function placesNamed(raw: string, repos: SweepRepo[]): string[] {
  if (isAbsolute(raw)) return [canonicalPath(raw)];
  const name = raw.trim().replace(/\/+$/, "").toLowerCase();
  const last = basename(name);
  if (!/[^.]/.test(last)) return [];
  return repos.flatMap((r) => {
    const branches = [name, ...[...r.names].filter((n) => name.startsWith(`${n}.`)).map((n) => name.slice(n.length + 1))];
    const launched = [...r.names].filter((n) => last.startsWith(`${n}.`)).flatMap((n) => [...r.bases].map((b) => canonicalPath(worktreePath(b, last.slice(n.length + 1))).toLowerCase()));
    const fits = (w: SweepWorktree) =>
      [w.path, w.listed].map((p) => basename(p).toLowerCase()).some((f) => f === last || f.endsWith(`.${last}`)) || branches.includes((w.branch ?? w.midway)?.toLowerCase() ?? "") || launched.includes(w.path.toLowerCase());
    return r.worktrees.filter(fits).map((w) => w.path);
  });
}

/** Where a row's worktree is. Without a full path that is also where a launch would put it, beside its repo's checkout. */
function placesOfRow(row: LiveRow, repo: string | null, repos: SweepRepo[]): string[] {
  const raw = row.worktree ?? "";
  if (isAbsolute(raw)) return [canonicalPath(raw)];
  const key = worktreeKeyOf({ ...row, branch: row.branch ?? "" });
  const bases = [...repos.filter((r) => repo === null || r.main === repo).flatMap((r) => [...r.bases]), ...(isAbsolute(row.repo) ? [row.repo.replace(/\/+$/, "")] : [])];
  return [...placesNamed(raw, repos), ...(key ? bases.map((b) => canonicalPath(worktreePath(b, key))) : [])];
}

type Live = Array<{ source: SweepSource; live: SpinoffLive }>;

async function readLive(sources: SweepSource[]): Promise<Live> {
  return Promise.all(sources.map(async (source) => ({ source, live: await reading(`the live spinoff rows of ${source.label}`, async () => checkLive(await source.live())) })));
}

/** List every repo again, in place. One that cannot be listed keeps its last answer and says why. */
async function relist(repos: SweepRepo[]): Promise<void> {
  await Promise.all(
    repos.map(async (r) => {
      try {
        const now = await listWorktrees(r.main);
        if (now[0]!.repo !== r.main) throw new AppError(`could not list the worktrees of ${r.main}: git answers for ${now[0]!.repo}`);
        r.worktrees = now;
        r.error = null;
      } catch (e) {
        r.error = (e as Error).message;
      }
    }),
  );
}

type Read = { facts: SweepFacts; live: Live; known: ThreadFacts };

/** The facts, read now. `again` makes it the small read before one delete. */
async function readFacts(opts: SweepOptions, seam: T3Seam, repos: SweepRepo[], checkouts: string[], prs: Map<string, SweepPr[] | null>, again?: { path: string; known: ThreadFacts }): Promise<Read> {
  let live = await readLive(opts.sources);
  const roleThreads = live.flatMap((l) => l.live.role_threads);
  const known = await reading("T3's threads", () => worktreeThreads(seam, { roleThreads, ...(again ? { again } : {}) }));
  const processes = await processSeam.get()();
  if (processes === null) throw new AppError("could not read the process table");
  // T3 can take seconds, and a row can go live or a worktree appear meanwhile: before a delete these are read last.
  if (again) [live] = await Promise.all([readLive(opts.sources), relist(repos)]);
  const rows = live.flatMap((l) => l.live.spinoffs).map((r): SweepRowFact => {
    const repo = repoOfRow(r, repos);
    return { ...r, repo, places: placesOfRow(r, repo, repos), pr: "unreadable" };
  });
  if (!again) {
    // One gh call per repo, and only where a handed-off row would otherwise hold a worktree.
    const ask = repos.filter((repo) => repo.swept && repo.worktrees.some((w) => !w.isMain && rows.some((r) => r.status === "ready-for-gate" && ownsWorktree(r, w))));
    await Promise.all(ask.map(async (repo) => prs.set(repo.main, await prSeam.get()(repo.main))));
  }
  for (const r of rows) {
    if (r.status !== "ready-for-gate") continue;
    // A row of no known repo has no pull request to ask for, so it stays live.
    r.pr = prStateFor(r, r.repo === null ? null : (prs.get(r.repo) ?? null));
  }
  const leases = live.flatMap((l) => l.live.leases).flatMap((l) => placesNamed(l.resource.slice("worktree:".length), repos).map((path) => ({ path, holder: l.holder, expired: l.expired })));
  return { facts: { cwd: canonicalPath(opts.cwd), checkouts, rows, threads: known.threads, leases, processes }, live, known };
}

function isMissing(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false; // unreadable is not missing
  }
}

/** What a worktree's folder was just before its delete. */
export interface FolderProof {
  /** Device, inode and birth time. */
  id: string;
  /** The text of its `.git` file. */
  git: string;
}

const idOf = (path: string) => {
  const s = lstatSync(path, { bigint: true });
  return s.isDirectory() ? `${s.dev}:${s.ino}:${s.birthtimeNs}` : null;
};

/**
 * Show that the folder git lists is still that worktree: its `.git` file names a record of this repo, and the record
 * names this folder. `gone` when there is no folder, so only git's record is left; null when it cannot be shown.
 */
export function proveFolder(wt: Pick<SweepWorktree, "path" | "listed" | "repo">): FolderProof | "gone" | null {
  if (isMissing(wt.listed)) return "gone";
  try {
    const id = idOf(wt.listed);
    const git = readText(join(wt.listed, ".git"));
    const to = gitdirOf(wt.listed);
    if (id === null || git === null || to === null || realpathSync(wt.listed) !== wt.path) return null;
    const admin = realpathSync(to);
    const back = readText(join(admin, "gitdir"));
    // Compared as written: two records can reach one folder through a symlink, and only one of them is its own.
    if (!back || (isAbsolute(back) ? back !== join(wt.listed, ".git") : canonicalPath(dirname(resolve(admin, back))) !== wt.path)) return null;
    const dotGit = join(wt.repo, ".git");
    const common = !existsSync(dotGit) ? wt.repo : statSync(dotGit).isDirectory() ? dotGit : gitdirOf(wt.repo);
    return common !== null && dirname(admin) === join(realpathSync(common), "worktrees") ? { id, git } : null;
  } catch {
    return null;
  }
}

/** Is the folder still the one `proof` is of, with its `.git` file untouched or already deleted? */
export function sameFolder(wt: Pick<SweepWorktree, "path" | "listed">, proof: FolderProof): boolean {
  try {
    const dotGit = join(wt.listed, ".git");
    return idOf(wt.listed) === proof.id && realpathSync(wt.listed) === wt.path && (isMissing(dotGit) || readText(dotGit) === proof.git);
  } catch {
    return false;
  }
}

/** A worktree somewhere under `root` that no list has, or a folder that cannot be looked into; else null. */
function strayIn(root: string, known: Set<string>): string | null {
  const queue = [root];
  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      if (isMissing(dir)) continue;
      return dir;
    }
    for (const e of entries) {
      if (e.name !== ".git") {
        if (e.isDirectory()) queue.push(join(dir, e.name));
      } else if (e.isFile() && !known.has(dir) && /\/worktrees\/[^/]+\/?$/.test(gitdirOf(dir) ?? "")) return dir;
    }
  }
  return null;
}

/** Delete the folder through git. `error` is null when it is gone; `unlisted` when git no longer has its record. */
async function removeWorktree(wt: SweepWorktree, proof: FolderProof | "gone"): Promise<{ error: string | null; unlisted: boolean }> {
  // One --force: it takes a dirty worktree, and still refuses one locked since the check.
  const r = await run(["git", "-C", wt.repo, "worktree", "remove", "--force", wt.listed]);
  if (r.ok) return { error: null, unlisted: true };
  // git drops its record even when a file would not go, and a folder git does not list is never swept again.
  const listed = await listWorktrees(wt.repo).then((l) => l.some((w) => w.listed === wt.listed), () => true);
  if (listed) return { error: r.err, unlisted: false };
  if (isMissing(wt.listed)) return { error: null, unlisted: true };
  if (proof === "gone" || !sameFolder(wt, proof)) return { error: "git dropped its record, and the folder there now is another one: it was left", unlisted: true };
  try {
    rmSync(wt.listed, { recursive: true, force: true });
    return { error: null, unlisted: true };
  } catch (e) {
    return { error: `its folder is still there (${(e as Error).message}): delete it by hand`, unlisted: true };
  }
}

/** Delete the worktree's local branch, unless it is a default branch or checked out elsewhere. */
async function removeBranch(wt: SweepWorktree, others: SweepWorktree[]): Promise<{ deleted: boolean; warning: string | null }> {
  const branch = wt.branch;
  if (branch === null || branch === "main" || branch === "master") return { deleted: false, warning: null };
  if (others.some((w) => w.repo === wt.repo && w.branch === branch)) return { deleted: false, warning: null };
  const head = await run(["git", "-C", wt.repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out.trim() === `refs/remotes/origin/${branch}`) return { deleted: false, warning: null };
  if (!(await run(["git", "-C", wt.repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).ok) return { deleted: false, warning: null };
  const r = await run(["git", "-C", wt.repo, "branch", "-D", "--", branch]);
  return { deleted: r.ok, warning: r.ok ? null : `branch ${branch} not deleted: ${r.err}` };
}

type Leftover = { source: SweepSource; leases: string[]; agents: string[] };

/** The worktree's leases and agents. Asked before the delete: a path through a symlink resolves only while it exists. */
function leftoversOf(wt: SweepWorktree, live: Live, repos: SweepRepo[]): Leftover[] {
  // A short name that also fits another worktree is left alone.
  const here = (raw: string) => {
    const places = placesNamed(raw, repos);
    return places.length > 0 && places.every((p) => inside(wt.path, p));
  };
  return live.map(({ source, live: l }) => ({
    source,
    leases: l.leases.map((x) => x.resource).filter((r) => here(r.slice("worktree:".length))),
    agents: l.agents.filter((a) => here(a.worktree)).map((a) => a.id),
  }));
}

/** Release the worktree's leases, mark its agents done and settle its idle threads. Each failure is a line. */
async function afterDelete(wt: SweepWorktree, seam: T3Seam, leftovers: Leftover[], threads: BoundThread[]): Promise<string[]> {
  const warnings: string[] = [];
  const attempt = async (what: string, step: () => Promise<string | null>) => {
    const failed = await step().catch((e: unknown) => (e as Error).message);
    if (failed !== null) warnings.push(`${what}: ${failed}`);
  };
  for (const { source, leases, agents } of leftovers) {
    for (const lease of leases) await attempt(`${lease} not released`, async () => ((await source.releaseExpired(lease)) ? null : "another holder has it, or it is gone"));
    for (const id of agents) await attempt(`agent ${id} not marked done`, () => source.agentDone(id));
  }
  for (const t of threads.filter((x) => !x.settled && inside(wt.path, x.path))) {
    await attempt(`T3 thread ${t.threadId} not settled`, async () => {
      await seam.settle(t.threadId);
      return null;
    });
  }
  return warnings;
}

/** When the oldest of these folders was made, in ms: no thread last touched before that works in one. */
function oldestOf(worktrees: SweepWorktree[]): number {
  return Math.min(
    ...worktrees.map((w) => {
      try {
        const s = lstatSync(w.listed, { throwIfNoEntry: false });
        return s ? Math.min(s.birthtimeMs, s.mtimeMs) : Infinity;
      } catch {
        return 0;
      }
    }),
  );
}

/** Plan, then delete one at a time, reading every fact again before each. Throws when a read fails before any delete. */
export async function sweepWorktrees(opts: SweepOptions): Promise<WorktreeSweepReport> {
  const dryRun = opts.dryRun === true;
  const seam = await reading("T3", opts.t3);
  // The rows first: a token or a host that cannot serve them is refused before anything else is asked.
  await readLive(opts.sources);
  const { repos, checkouts, broken, unlisted } = await findRepos(opts);
  const prs = new Map<string, SweepPr[] | null>();
  const { facts, known } = await readFacts(opts, seam, repos, checkouts, prs);
  let all = repos.flatMap((r) => r.worktrees);
  const repoOf = new Map(repos.map((r) => [r.main, r]));
  const swept = (repo: string) => repoOf.get(repo)!.swept;
  let plan = planSweep(all, facts, swept);
  const going = all.filter((wt, i) => swept(wt.repo) && plan[i]!.keep === null);
  if (going.length > 0) {
    // The slow part of T3, asked only when something would go. `known` gets them too: the read before a delete asks again.
    known.threads.push(...(await reading("T3's threads", () => settledWaiting(seam, known, oldestOf(going)))));
    plan = planSweep(all, { ...facts, threads: known.threads }, swept);
  }
  const line = (wt: SweepWorktree): SweepLine => ({ project: repoOf.get(wt.repo)!.projects.join(", "), checkout: wt.repo, path: wt.path, branch: wt.branch });
  const report: WorktreeSweepReport = { dry_run: dryRun, projects: [], removed: [], kept: [], failed: [] };
  const doomed: SweepWorktree[] = [];
  all.forEach((wt, i) => {
    const d = plan[i]!;
    if (!swept(wt.repo)) return;
    if (d.keep !== null) report.kept.push({ ...line(wt), rule: d.keep, reason: d.reason });
    else doomed.push(wt);
  });
  // An inner worktree goes before the one around it, so the outer one sees whether it went.
  doomed.sort((a, b) => b.path.length - a.path.length);
  const blind = () => unlisted || repos.some((r) => r.error !== null);
  let stopped: string | null = null;
  for (const planned of doomed) {
    const repo = repoOf.get(planned.repo)!;
    const fail = (error: string) => void report.failed.push({ ...line(planned), error });
    if (stopped !== null) {
      fail(`not deleted: ${stopped}`);
      continue;
    }
    // A repo git cannot list can have a worktree in here that no list shows, so the folder itself is searched. That
    // can take seconds, so it comes before the facts are read again.
    const searched = blind();
    const stray = searched ? strayIn(planned.path, new Set(repos.flatMap((r) => r.worktrees.map((w) => w.path)))) : null;
    let now: Pick<Read, "facts" | "live"> = { facts: { ...facts, threads: known.threads }, live: [] };
    if (!dryRun) {
      try {
        now = await readFacts(opts, seam, repos, checkouts, prs, { path: planned.path, known });
      } catch (e) {
        stopped = (e as Error).message;
        fail(`not deleted: ${stopped}`);
        continue;
      }
      all = repos.flatMap((r) => r.worktrees);
      const error = repo.error ?? (searched ? null : repos.find((r) => r.error !== null)?.error);
      if (error) {
        fail(`not deleted: ${error}`);
        continue;
      }
    }
    const wt = all.find((w) => w.path === planned.path && w.repo === planned.repo);
    if (!wt) continue; // someone else removed it since the plan
    const others = all.filter((w) => w !== wt);
    const decided = decideWorktree(wt, now.facts);
    if (decided.keep !== null) {
      report.kept.push({ ...line(wt), rule: decided.keep, reason: decided.reason });
      continue;
    }
    const inner = others.find((w) => inside(wt.path, w.path))?.path;
    if (inner !== undefined || stray !== null) {
      const reason = inner !== undefined ? `${inner} is inside it and is still there` : `${stray} is inside it, and is a worktree of a repo that could not be listed or a folder that cannot be read`;
      report.kept.push({ ...line(wt), rule: "contains", reason });
      continue;
    }
    const proof = proveFolder(wt);
    if (proof === null) {
      fail("what is there now cannot be shown to be this worktree, so it was left: look at it, then delete it by hand or run git worktree prune");
      continue;
    }
    if (dryRun) {
      report.removed.push({ ...line(wt), reason: decided.reason, branch_deleted: false, warnings: [] });
      all = others;
      continue;
    }
    const leftovers = leftoversOf(wt, now.live, repos);
    const { error, unlisted: dropped } = await removeWorktree(wt, proof);
    if (!dropped) {
      fail(error ?? "not deleted");
      continue;
    }
    repo.worktrees = repo.worktrees.filter((w) => w !== wt);
    const branch = await removeBranch(wt, others);
    const warnings = [...(branch.warning ? [branch.warning] : []), ...(await afterDelete(wt, seam, leftovers, now.facts.threads))];
    // The next sweep no longer sees a worktree git dropped, so the rest is cleaned up even when its folder would not go.
    if (error !== null) report.failed.push({ ...line(wt), error: [error, ...warnings].join("; ") });
    else report.removed.push({ ...line(wt), reason: decided.reason, branch_deleted: branch.deleted, warnings });
  }
  for (const b of broken) {
    report.failed.push({ project: b.project, checkout: b.checkout, path: b.checkout, branch: null, error: b.error });
    report.projects.push({ project: b.project, checkout: b.checkout, removed: 0, kept: 0, failed: 1 });
  }
  for (const { main, projects } of repos.filter((r) => r.swept)) {
    const count = (list: SweepLine[]) => list.filter((l) => l.checkout === main).length;
    report.projects.push({ project: projects.join(", "), checkout: main, removed: count(report.removed), kept: count(report.kept), failed: count(report.failed) });
  }
  return report;
}

/** The human report: each project's counts, then a line per worktree, the deleted ones first. Pure. */
export function renderWorktreeSweep(r: WorktreeSweepReport): string {
  const verb = r.dry_run ? "would delete" : "deleted";
  const name = (l: SweepLine) => `${l.path} [${l.branch ?? "detached"}]`;
  const lines = r.projects.flatMap((p) => {
    const mine = <T extends SweepLine>(list: T[]) => list.filter((l) => l.checkout === p.checkout);
    return [
      `${p.project}: ${p.removed} ${verb}, ${p.kept} kept, ${p.failed} failed`,
      ...mine(r.removed).flatMap((l) => [`  ${verb} ${name(l)}: ${l.reason}`, ...l.warnings.map((w) => `    WARNING: ${w}`)]),
      ...mine(r.failed).map((l) => `  FAILED ${name(l)}: ${l.error}`),
      ...mine(r.kept).map((l) => `  kept ${name(l)}: ${l.reason}`),
    ];
  });
  const total = `total: ${r.removed.length} ${verb}, ${r.kept.length} kept, ${r.failed.length} failed${r.dry_run ? " (dry run, nothing changed)" : ""}`;
  return [...lines, total].join("\n");
}

/** The command's own arguments. Anything that looks like a narrower sweep but is not `--project` is refused, never ignored. */
export function sweepArgs(ctx: { args: string[]; flags: object }): { project: string | undefined; dryRun: boolean } {
  const flags = ctx.flags as Record<string, unknown>;
  if (ctx.args.length > 1 || flags.repo !== undefined) throw new UsageError("spinoff sweep takes no argument and no --repo: name one project with --project <slug>");
  const project = flags.project;
  if (project !== undefined && (typeof project !== "string" || !project.trim())) throw new UsageError("--project needs a project slug");
  return { project: typeof project === "string" ? project.trim() : undefined, dryRun: flags["dry-run"] === true };
}

/** Print a report in the run's mode; exit 1 when a delete, or a step after one, failed. */
export function emitWorktreeSweep(ctx: { mode: string; exit?: number | undefined }, r: WorktreeSweepReport): void {
  print(ctx.mode === "json" ? JSON.stringify(r, null, 2) : ctx.mode === "quiet" ? r.removed.map((l) => l.path).join("\n") : renderWorktreeSweep(r));
  if (r.failed.length > 0 || r.removed.some((l) => l.warnings.length > 0)) ctx.exit = 1;
}
