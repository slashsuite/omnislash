// `ob spinoff sweep`: delete every git worktree that no live work holds, in every project with a checkout here.
//
// The spinoff row decides, never git: a dirty or unpushed worktree goes like any other, with its local branch, and
// nothing is stashed, pushed or copied. `decideWorktree` is the whole choice, pure over facts read in bulk; the runner
// reads those facts again before each delete. Any read that fails deletes nothing (or nothing more).
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { checkoutCandidates, TEAM_HOME_DIR, teamFolders } from "../../../apps/cli/src/dev-folders.ts";
import { AppError, UsageError } from "../../../apps/cli/src/errors.ts";
import { print } from "../../../apps/cli/src/output.ts";
import { projectStatusOf } from "../../../apps/cli/src/project-status.ts";
import type { Project } from "../../../apps/cli/src/project.ts";
import { canonicalPath, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { inside, settledWaiting, worktreeThreads, type BoundThread, type ThreadFacts } from "../../../apps/cli/src/t3/worktree-threads.ts";
import { defineSeam } from "../../../apps/cli/src/test-seams.ts";
import { builderIdOf, legRef, refKey } from "./clean-repo.ts";
import { worktreeKeyOf, worktreePath } from "./commands/spinoff.ts";
import { branchName, checkLive, type LiveRow, type SpinoffLive } from "./spinoff-live.ts";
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
  /** Nothing is at its path: the folder was moved or deleted, and the two look the same from here. */
  missing: boolean;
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
  /** The checkouts the projects are configured with and every place one is looked for, never deleted. */
  checkouts: string[];
  rows: SweepRowFact[];
  threads: BoundThread[];
  leases: Array<{ path: string; holder: string | null; expired: boolean }>;
  processes: Array<{ pid: number; paths: string[] }>;
}

export type KeepRule = "main" | "checkout" | "cwd" | "symlink" | "locked" | "row" | "thread" | "lease" | "process" | "missing" | "contains";
export type SweepDecision = { keep: KeepRule; reason: string } | { keep: null; reason: string };

/** A row's branch as written and as git names it. Both match: git allows a branch that is itself called `refs/heads/a`. */
const branchesOf = (row: Pick<LiveRow, "branch">) => [...new Set([row.branch ?? "", branchName(row.branch)])];

function ownsWorktree(row: SweepRowFact, wt: SweepWorktree): boolean {
  if (row.places.some((p) => inside(wt.path, p))) return true;
  const branch = wt.branch ?? wt.midway;
  return branch !== null && branchesOf(row).includes(branch) && (row.repo === null || row.repo === wt.repo);
}

/** Keep one worktree, and why, or delete it. Pure. */
export function decideWorktree(wt: SweepWorktree, facts: SweepFacts): SweepDecision {
  if (wt.isMain) return { keep: "main", reason: "the main checkout" };
  if (facts.checkouts.some((c) => inside(wt.path, c))) return { keep: "checkout", reason: "where a project's checkout is, or is looked for" };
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
  if (wt.missing) return { keep: "missing", reason: `its folder is not there (from ${wt.repo}: git worktree repair <new path> if it was moved; git worktree prune if it was deleted, after repairing every moved one)` };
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

/** The branches a rebase or bisect will go back to or move, from a worktree's git folder. */
function midwayIn(admin: string, read: (path: string) => string | null = readText): string[] {
  const names = ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"].map((f) => read(join(admin, f)) ?? "");
  // `rebase --update-refs` lists the other branches it will move, each above its old and new commit.
  const moved = (read(join(admin, "rebase-merge/update-refs")) ?? "").split("\n").filter((l) => l.startsWith("refs/heads/"));
  return [...names, ...moved].filter(Boolean).map((n) => n.replace(/^refs\/heads\//, ""));
}

function midwayBranch(folder: string): string | null {
  const admin = gitdirOf(folder);
  return admin === null ? null : (midwayIn(admin)[0] ?? null);
}

async function listWorktrees(checkout: string): Promise<SweepWorktree[]> {
  const r = await run(["git", "-C", checkout, "worktree", "list", "--porcelain", "-z"]);
  const found = r.ok ? parseWorktrees(r.out) : [];
  if (found.length === 0) throw new AppError(`could not list the worktrees of ${checkout}: ${r.ok ? "git listed none" : r.err}`);
  const repo = canonicalPath(found[0]!.path);
  return found.map((w, i) => ({ path: canonicalPath(w.path), listed: w.path, branch: w.branch, midway: w.branch === null ? midwayBranch(w.path) : null, isMain: i === 0, locked: w.locked, symlink: isSymlink(w.path), missing: isMissing(w.path), repo }));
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

/** The process table the sweep reads (each pid with its cwd and binary), or null where /proc cannot be read. */
export async function processTable(): Promise<ProcessTable | null> {
  return processSeam.get()();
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
  /** Drops the agent row alone: a live lease the agent holds on other work stays. The error, or null. */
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
  const protect = (path: string) => {
    if (path.trim()) checkouts.add(canonicalPath(path));
  };
  const teams = teamFolders(home);
  for (const team of teams) protect(join(home, "dev", team, TEAM_HOME_DIR));
  let known = false;
  for (const { source, projects, map } of read) {
    for (const path of Object.values(map)) protect(path);
    for (const p of projects) {
      // As `ob project list`: an archived project is swept only when it is named.
      const asked = want === undefined ? projectStatusOf(p) !== "archived" : [p.id, p.name, p.key].some((n) => n?.toLowerCase() === want);
      if (want !== undefined && asked && source.swept) known = true;
      const names = [...new Set([p.id, p.name, ...(p.git_remote ? [lastSegment(p.git_remote)] : [])])];
      const guesses = names.flatMap((n) => checkoutCandidates(n, home, teams));
      const checkout = [...names.map((n) => map[n]), ...guesses].find(isGit);
      // Every place one could be, not only the one found: another can hold a second copy.
      for (const path of guesses) protect(path);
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
  return { repos: [...repos.values()], checkouts: [...checkouts], broken };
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

/** The paths a live lease or row holds by `raw`: a short name can go on into a folder (`app.b/apps`), so each leading part counts. */
function placesHeld(raw: string, repos: SweepRepo[]): string[] {
  if (isAbsolute(raw)) return placesNamed(raw, repos);
  const parts = raw.split("/");
  return [...new Set(parts.flatMap((_, i) => placesNamed(parts.slice(0, i + 1).join("/"), repos)))];
}

/** Where a row's worktree is. Without a full path that is also where a launch would put it, beside its repo's checkout. */
function placesOfRow(row: LiveRow, repo: string | null, repos: SweepRepo[]): string[] {
  const raw = row.worktree ?? "";
  if (isAbsolute(raw)) return [canonicalPath(raw)];
  const keys = [...new Set(branchesOf(row).map((branch) => worktreeKeyOf({ ...row, branch })))].filter(Boolean);
  const bases = [...repos.filter((r) => repo === null || r.main === repo).flatMap((r) => [...r.bases]), ...(isAbsolute(row.repo) ? [row.repo.replace(/\/+$/, "")] : [])];
  return [...placesHeld(raw, repos), ...keys.flatMap((key) => bases.map((b) => canonicalPath(worktreePath(b, key))))];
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
  const leases = live.flatMap((l) => l.live.leases).flatMap((l) => placesHeld(l.resource.slice("worktree:".length), repos).map((path) => ({ path, holder: l.holder, expired: l.expired })));
  return { facts: { cwd: canonicalPath(opts.cwd), checkouts, rows, threads: known.threads, leases, processes }, live, known };
}

function isMissing(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false; // unreadable is not missing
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
      if (e.isDirectory()) queue.push(join(dir, e.name));
      else if (e.name === ".git" && e.isFile() && !known.has(dir) && /\/worktrees\/[^/]+\/?$/.test(gitdirOf(dir) ?? "")) return dir;
    }
  }
  return null;
}

/**
 * Delete the worktree through git alone, which first checks that the folder's `.git` file is of this worktree. Null when
 * it is gone, else git's message: whatever is left then stays, because a leftover folder is better than a wrong delete.
 */
async function removeWorktree(wt: SweepWorktree): Promise<string | null> {
  // One --force: it takes a dirty worktree, and still refuses one locked since the check.
  const r = await run(["git", "-C", wt.repo, "worktree", "remove", "--force", wt.listed]);
  return r.ok ? null : r.err;
}

/** The commit the worktree's branch is at, or null when it has no branch or no commit. */
async function branchTip(wt: SweepWorktree): Promise<string | null> {
  if (wt.branch === null) return null;
  const r = await run(["git", "-C", wt.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${wt.branch}`]);
  return (r.ok && r.out.trim()) || null;
}

/** May this be the repo's default branch? With an `origin` whose HEAD is not set the default is not known, so any may be. */
async function maybeDefault(repo: string, branch: string): Promise<boolean> {
  if (branch === "main" || branch === "master") return true;
  const head = await run(["git", "-C", repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (head.ok) return head.out.trim() === `refs/remotes/origin/${branch}`;
  const remotes = await run(["git", "-C", repo, "remote"]);
  return !remotes.ok || remotes.out.split("\n").includes("origin");
}

/**
 * Does a worktree of the repo, as git lists them now, have the branch checked out or in a rebase or bisect? Those are read
 * from the repo's own records, so the main checkout counts, and so does a worktree whose folder is away. True when it
 * cannot be read.
 */
async function branchInUse(repo: string, branch: string): Promise<boolean> {
  try {
    if ((await listWorktrees(repo)).some((w) => w.branch === branch)) return true;
    const common = await run(["git", "-C", repo, "rev-parse", "--git-common-dir"]);
    if (!common.ok) return true;
    const admin = resolve(repo, common.out.replace(/\n$/, ""));
    const linked = join(admin, "worktrees");
    const read = (path: string) => (isMissing(path) ? null : readFileSync(path, "utf8").trim()); // throws when unreadable
    return [admin, ...(isMissing(linked) ? [] : readdirSync(linked).map((d) => join(linked, d)))].some((d) => midwayIn(d, read).includes(branch));
  } catch {
    return true;
  }
}

/**
 * Delete the removed worktree's local branch, unless it may be the default branch or another worktree uses it. Only at
 * `tip`, read before the remove: a commit made since then keeps it. `git branch -D` has no such check, and `update-ref`
 * has none for a branch in use.
 */
async function removeBranch(wt: SweepWorktree, tip: string | null): Promise<{ deleted: boolean; warning: string | null }> {
  const branch = wt.branch;
  if (branch === null || tip === null || (await maybeDefault(wt.repo, branch)) || (await branchInUse(wt.repo, branch))) return { deleted: false, warning: null };
  const r = await run(["git", "-C", wt.repo, "update-ref", "--no-deref", "-d", `refs/heads/${branch}`, tip]);
  if (!r.ok) return { deleted: false, warning: `branch ${branch} not deleted: ${r.err}` };
  await run(["git", "-C", wt.repo, "config", "--local", "--remove-section", `branch.${branch}`]); // fails when it has none
  return { deleted: true, warning: null };
}

type Leftover = { source: SweepSource; leases: string[]; agents: string[] };

/**
 * The worktree's leases and agents, but for the builder of any row the servers still give as live, one whose pull request
 * ended included: closing the row ends that agent. Asked before the delete: a path through a symlink resolves only while
 * it exists.
 */
function leftoversOf(wt: SweepWorktree, live: Live, repos: SweepRepo[]): Leftover[] {
  // A short name that also fits another worktree is left alone.
  const here = (raw: string) => {
    const places = placesNamed(raw, repos);
    return places.length > 0 && places.every((p) => inside(wt.path, p));
  };
  // The ref too: a row handed off on a new branch keeps the builder id it had.
  const builders = new Set(live.flatMap((l) => l.live.spinoffs).flatMap((r) => [refKey(legRef(r.ticket_ref, r.trial_leg)), ...branchesOf(r).map((branch) => builderIdOf({ ...r, branch }))]));
  return live.map(({ source, live: l }) => ({
    source,
    leases: l.leases.map((x) => x.resource).filter((r) => here(r.slice("worktree:".length))),
    agents: l.agents.filter((a) => !builders.has(a.id) && here(a.worktree)).map((a) => a.id),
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

/** Plan, then delete one at a time, reading every fact again before each. Throws when a read fails before any delete. */
export async function sweepWorktrees(opts: SweepOptions): Promise<WorktreeSweepReport> {
  const dryRun = opts.dryRun === true;
  const seam = await reading("T3", opts.t3);
  // The rows first: a token or a host that cannot serve them is refused before anything else is asked.
  await readLive(opts.sources);
  const { repos, checkouts, broken } = await findRepos(opts);
  const prs = new Map<string, SweepPr[] | null>();
  const { facts, known } = await readFacts(opts, seam, repos, checkouts, prs);
  let all = repos.flatMap((r) => r.worktrees);
  const repoOf = new Map(repos.map((r) => [r.main, r]));
  const swept = (repo: string) => repoOf.get(repo)!.swept;
  let plan = planSweep(all, facts, swept);
  if (all.some((wt, i) => swept(wt.repo) && plan[i]!.keep === null)) {
    // The slow part of T3, asked only when something would go. `known` gets them too: the read before a delete asks again.
    known.threads.push(...(await reading("T3's threads", () => settledWaiting(seam, known))));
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
  let stopped: string | null = null;
  for (const planned of doomed) {
    const repo = repoOf.get(planned.repo)!;
    const fail = (error: string) => void report.failed.push({ ...line(planned), error });
    if (stopped !== null) {
      fail(`not deleted: ${stopped}`);
      continue;
    }
    // A repo ob does not know, or git cannot list, can have a worktree in here that no list shows, so the folder itself
    // is searched. That can take seconds, so it comes before the facts are read again.
    const stray = strayIn(planned.path, new Set(repos.flatMap((r) => r.worktrees.map((w) => w.path))));
    const listable = repos.filter((r) => r.error === null);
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
      // A repo that stopped listing since the search can have a new worktree in here.
      const error = repo.error ?? listable.find((r) => r.error !== null)?.error;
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
      const reason = inner !== undefined ? `${inner} is inside it and is still there` : stray === wt.path ? "its folder cannot be read" : `${stray} is inside it, and is a worktree in no list or a folder that cannot be read`;
      report.kept.push({ ...line(wt), rule: "contains", reason });
      continue;
    }
    if (dryRun) {
      report.removed.push({ ...line(wt), reason: decided.reason, branch_deleted: false, warnings: [] });
      all = others;
      continue;
    }
    const leftovers = leftoversOf(wt, now.live, repos);
    const tip = await branchTip(wt);
    const error = await removeWorktree(wt);
    if (error !== null) {
      fail(error);
      continue;
    }
    repo.worktrees = repo.worktrees.filter((w) => w !== wt);
    const branch = await removeBranch(wt, tip);
    const warnings = [...(branch.warning ? [branch.warning] : []), ...(await afterDelete(wt, seam, leftovers, now.facts.threads))];
    report.removed.push({ ...line(wt), reason: decided.reason, branch_deleted: branch.deleted, warnings });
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
