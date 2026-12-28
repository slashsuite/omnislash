import { existsSync, readFileSync, realpathSync } from "node:fs";
import { AppError } from "../../../apps/cli/src/errors.ts";
import { warn } from "../../../apps/cli/src/output.ts";
import type { SpinoffRow, StampInput } from "./commands/spinoff.ts";
import { refKey } from "./clean-repo.ts";

// Demos: a ticket tagged `demo` runs a pinned copy of a repo (a worktree at one commit) whose server stays up
// until the owner ends it with `ob spinoff demo-done <ref>`. A demo has no commit to gate and no PR to land, so
// it follows the spike pattern: the row stays `launched` while the demo runs, and its end is an ordinary
// `failed` row whose error carries the `demo:` marker. A demo row is known by its branch, `demo/<ref>`, so
// every lifecycle pass can leave it alone without reading the ticket's tags.

const DEMO_TAG = "demo";
const DEMO_PREFIX = "demo:";
const DEMO_BRANCH_PREFIX = "demo/";
/** The section a demo's body must carry: what to run and how. */
export const DEMO_SECTION = "Demo";
/** How long `demo-done` waits after SIGTERM before it sends SIGKILL. */
const DEMO_STOP_GRACE_MS = 10_000;

/** Is this item a demo? The tag is matched exactly: `demo-kind` is not one. Pure. */
export function isDemoTagged(tags: readonly string[]): boolean {
  return tags.some((t) => t.trim().toLowerCase() === DEMO_TAG);
}

/** The branch a demo row runs on: `demo/<ref, lower case>`. Pure. */
export function demoBranchFor(ref: string): string {
  return `${DEMO_BRANCH_PREFIX}${ref.trim().toLowerCase()}`;
}

/** Is this a demo row's branch? Pure. */
export function isDemoBranch(branch: string | null | undefined): boolean {
  return (branch ?? "").startsWith(DEMO_BRANCH_PREFIX);
}

/** Is this a demo row (live or ended)? Read off the branch alone. Pure. */
export function isDemoRow(row: { branch?: string | null | undefined }): boolean {
  return isDemoBranch(row.branch);
}

/** What `demo-done` records as the row's error: the marker, then the note. Pure. */
export function demoEndError(note: string | null | undefined): string {
  const text = (note ?? "").trim();
  return `${DEMO_PREFIX} ${text || "done"}`;
}

/** Was this row ended by `demo-done`? Pure. */
export function isDemoEnd(row: Pick<SpinoffRow, "status" | "error">): boolean {
  return row.status === "failed" && (row.error ?? "").startsWith(DEMO_PREFIX);
}

/** The refusal a handoff on a demo gets, on every path. Pure. */
export function demoHandoffRefusal(ref: string): string {
  return `a demo has no handoff; end it with ob spinoff demo-done ${ref}`;
}

/** The refusal `ob close` gets while the demo still runs. Pure. */
export function demoCloseRefusal(ref: string, row: Pick<SpinoffRow, "id" | "worktree">): string {
  return `${ref} is a demo that is still running (spinoff #${row.id}, worktree ${row.worktree}); end it with ob spinoff demo-done ${ref}, which also closes the ticket`;
}

/** The refusal a second dispatch gets while a demo row is live: it names the row, its worktree and its thread. Pure. */
export function liveDemoRefusal(ref: string, row: Pick<SpinoffRow, "id" | "status" | "worktree" | "t3_thread_id">): string {
  return (
    `not dispatched: ${ref} already has a live demo, spinoff #${row.id} (${row.status}), worktree ${row.worktree}, thread ${row.t3_thread_id ?? "none yet"}. ` +
    `Nothing was queued. One demo runs per ticket; end it first with ob spinoff demo-done ${ref}`
  );
}

/** How the demo code runs git: the caller's shell seam, so tests share the one the rest of spinoff uses. */
export type DemoSh = (cmd: string[], cwd?: string, timeoutMs?: number) => { ok: boolean; out?: string; err?: string };

const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * The commit a demo is pinned to, resolved in `repoPath` (a checkout on this machine). With `--sha` it is that
 * commit, refused (exit 1, before any row) when git does not know it. With none it is `origin/main` after a
 * fetch, or local `main` in a repo with no origin. A full sha is returned. A full sha with no checkout here is
 * taken as given: the server's `queue` half has no checkout, and the client resolved it.
 */
export function resolveDemoSha(sh: DemoSh, repoPath: string, sha: string | undefined): string {
  const want = sha?.trim();
  if (!existsSync(repoPath)) {
    if (want && FULL_SHA.test(want)) return want;
    throw new AppError(`demo: no checkout of the repo at ${repoPath} on this machine to resolve ${want ? `--sha ${want}` : "origin/main"} in; nothing was queued`);
  }
  const hasOrigin = sh(["git", "-C", repoPath, "remote", "get-url", "origin"]).ok;
  if (hasOrigin && !sh(["git", "-C", repoPath, "fetch", "--quiet", "origin", "main"], undefined, 30_000).ok) {
    warn(`demo: git fetch origin main failed in ${repoPath} (offline?); pinning to the origin/main this checkout already has`);
  }
  if (want) {
    if (!sh(["git", "-C", repoPath, "cat-file", "-e", `${want}^{commit}`]).ok) {
      throw new AppError(`demo: no commit ${want} in ${repoPath} (git cat-file -e found none); nothing was queued`);
    }
    const full = sh(["git", "-C", repoPath, "rev-parse", "--verify", `${want}^{commit}`]);
    if (!full.ok || !full.out?.trim()) throw new AppError(`demo: git could not resolve ${want} in ${repoPath}; nothing was queued`);
    return full.out.trim();
  }
  for (const ref of hasOrigin ? ["origin/main", "main"] : ["main"]) {
    const r = sh(["git", "-C", repoPath, "rev-parse", "--verify", `${ref}^{commit}`]);
    if (r.ok && r.out?.trim()) return r.out.trim();
  }
  throw new AppError(`demo: ${repoPath} has no origin/main or main to pin the demo to; pass --sha <sha>; nothing was queued`);
}

/**
 * An old demo copy is adopted only when it sits at the pinned commit. Two leftovers are checked: a worktree on
 * disk at the path, and a `demo/<ref>` branch (git would check that branch out, at its own commit, in place of
 * a new one). Any other commit is a different demo, so the dispatch refuses and names it (exit 1, before any row).
 */
export function refuseStaleDemoWorktree(sh: DemoSh, repoPath: string, path: string, branch: string, baseSha: string): void {
  const cleanUp = `Remove it (git -C ${repoPath} worktree remove --force ${path}; git -C ${repoPath} branch -D ${branch}) or pin the demo to its commit with --sha`;
  if (existsSync(path)) {
    const head = sh(["git", "-C", path, "rev-parse", "HEAD"]);
    const at = head.ok ? head.out?.trim() : null;
    if (at !== baseSha) {
      throw new AppError(
        `not dispatched: an old demo worktree is on disk at ${path} at ${at ? at.slice(0, 12) : "an unreadable HEAD"}, not the pinned ${baseSha.slice(0, 12)}. Nothing was queued. ${cleanUp}`,
      );
    }
  }
  if (!existsSync(repoPath)) return;
  const tip = sh(["git", "-C", repoPath, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  const at = tip.ok ? tip.out?.trim() : null;
  if (at && at !== baseSha) {
    throw new AppError(`not dispatched: an old branch ${branch} is at ${at.slice(0, 12)}, not the pinned ${baseSha.slice(0, 12)}. Nothing was queued. ${cleanUp}`);
  }
}

/**
 * The demo half of a dispatch, the same on every path: refuse a second live demo, resolve the pinned commit
 * in `repoPath` (this machine's checkout) and refuse an old copy at another commit. Returns the full sha.
 */
export function pinDemoDispatch(
  sh: DemoSh,
  input: { ref: string; repoPath: string; branch: string; worktree: string; sha: string | undefined; live: Pick<SpinoffRow, "id" | "status" | "worktree" | "t3_thread_id" | "base_sha"> | null | undefined },
): string {
  const queued = input.live?.status === "pending" ? input.live : null; // `spinoff queue` made it: this dispatch launches it
  if (input.live && !queued) throw new AppError(liveDemoRefusal(input.ref, input.live));
  if (queued?.base_sha && input.sha === undefined) return queued.base_sha;
  const baseSha = resolveDemoSha(sh, input.repoPath, input.sha);
  if (queued?.base_sha && queued.base_sha !== baseSha) {
    throw new AppError(`demo ${input.ref}: spinoff #${queued.id} is queued at ${queued.base_sha.slice(0, 12)}, not ${baseSha.slice(0, 12)}; drop --sha to launch it, or end it with ob spinoff demo-done ${input.ref}`);
  }
  refuseStaleDemoWorktree(sh, input.repoPath, input.worktree, input.branch, baseSha);
  return baseSha;
}

// --- ob spinoff demo-done ------------------------------------------------------------------------------

const SUFFIX = "-before";
/** A demo's before copy: its worktree and branch are the after copy's with `-before` appended. Pure. */
export function beforeWorktreeOf(worktree: string): string {
  return `${worktree}${SUFFIX}`;
}
export function beforeBranchOf(branch: string): string {
  return `${branch}${SUFFIX}`;
}

/** The lease holder of one copy's ports: `demo:<ref key>:<side>`. Pure. */
export function demoHolder(ref: string, side: "after" | "before"): string {
  return `demo:${refKey(ref)}:${side}`;
}

/** One process's working folder and executable (`worktree-sweep`'s process read). */
export type DemoProcessTable = Array<{ pid: number; paths: string[] }>;

/** The IO `demo-done` performs, so the store path and the API client share one sequence. */
export interface DemoDoneDeps {
  sh: DemoSh;
  /** The repo checkout on this machine the row's worktree belongs to. */
  repoPath: string;
  /** Every process's cwd and binary, or null when the table cannot be read. */
  processes(): Promise<DemoProcessTable | null>;
  /** Send `signal` to `pid`; false when it is already gone. */
  kill(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean;
  /** Is `pid` still running (a zombie counts as gone)? */
  alive(pid: number): boolean;
  /** Record the failed outcome; null when applied, else the failure. */
  stamp(input: StampInput): Promise<string | null>;
  /** Deregister the row's agent and release its own leases. */
  finishAgent(agentId: string): Promise<{ done: boolean; error: string | null }>;
  /** Is the ticket closed already? */
  closed(): Promise<boolean>;
  /** Close the ticket with the note. */
  close(note: string): Promise<void>;
  /** Release every lease the given holders hold; the resources released. */
  releaseLeases(holders: string[]): Promise<string[]>;
}

/** What a `demo-done` run did, one line per step, and what it found already done. */
export interface DemoDoneResult {
  id: number;
  ticket: string;
  lines: string[];
  /** True when every step was already done before this run. */
  noop: boolean;
}

/** Is `path` the folder `dir` or inside it? Pure. */
function insideDir(path: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, "");
  return path === d || path.startsWith(`${d}/`);
}

/** Every pid whose cwd or binary is inside `worktree`, except `own`. */
export function demoPids(table: DemoProcessTable, worktree: string, own: readonly number[]): number[] {
  // /proc gives canonical paths, so a worktree reached through a symlink is matched by its real path too.
  const dirs = [worktree];
  try {
    const real = realpathSync(worktree);
    if (real !== worktree) dirs.push(real);
  } catch {
    // gone already: only the recorded path can match
  }
  return table.filter((p) => !own.includes(p.pid) && p.paths.some((path) => dirs.some((d) => insideDir(path, d)))).map((p) => p.pid).sort((a, b) => a - b);
}

/** Linux: a zombie has ended and only waits for its parent to read it. Elsewhere, a signal 0 says. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state !== "Z" && state !== "X";
  } catch {
    return true;
  }
}

/**
 * This process and every ancestor up to pid 1 (Linux, read from /proc). `demo-done` may run inside the demo's own
 * thread, whose shell and agent have their cwd in the worktree: none of them may be signalled. Elsewhere, the
 * parent alone.
 */
function ownProcessChain(): number[] {
  const chain = [process.pid];
  let pid = process.pid;
  for (let i = 0; i < 128; i++) {
    let parent: number;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    } catch {
      if (!chain.includes(process.ppid)) chain.push(process.ppid);
      break;
    }
    if (!Number.isInteger(parent) || parent <= 1 || chain.includes(parent)) break;
    chain.push(parent);
    pid = parent;
  }
  return chain;
}

/** Send a signal; false when the process is already gone. */
export function pidKill(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function stopProcesses(worktree: string, deps: DemoDoneDeps, lines: string[]): Promise<void> {
  const table = await deps.processes();
  if (!table) throw new AppError(`demo-done: could not read the process table, so the processes in ${worktree} were not stopped; nothing was removed. Run it again`);
  const pids = demoPids(table, worktree, ownProcessChain());
  if (pids.length === 0) {
    lines.push(`  processes: none running in ${worktree}`);
    return;
  }
  const termed = pids.filter((pid) => deps.kill(pid, "SIGTERM"));
  const deadline = Date.now() + DEMO_STOP_GRACE_MS;
  while (termed.some((pid) => deps.alive(pid)) && Date.now() < deadline) await Bun.sleep(100);
  for (const pid of pids) {
    if (!termed.includes(pid)) {
      lines.push(`  pid ${pid}: already gone`);
      continue;
    }
    if (!deps.alive(pid)) {
      lines.push(`  pid ${pid}: stopped (SIGTERM)`);
      continue;
    }
    deps.kill(pid, "SIGKILL");
    lines.push(`  pid ${pid}: stopped (SIGKILL after ${Math.round(DEMO_STOP_GRACE_MS / 1000)} s)`);
  }
}

function removeWorktree(row: SpinoffRow, deps: DemoDoneDeps, lines: string[]): void {
  // Run from inside the demo (its own thread), the cwd would vanish with the folder: step out to the repo first.
  if (insideDir(process.cwd(), row.worktree) && existsSync(deps.repoPath)) process.chdir(deps.repoPath);
  if (existsSync(row.worktree)) {
    const rm = deps.sh(["git", "-C", deps.repoPath, "worktree", "remove", "--force", row.worktree]);
    if (!rm.ok || existsSync(row.worktree)) throw new AppError(`demo-done: git worktree remove --force ${row.worktree} failed: ${rm.err || "the folder is still there"}`);
    lines.push(`  worktree: removed ${row.worktree}`);
  } else {
    lines.push(`  worktree: already removed (${row.worktree})`);
  }
  deps.sh(["git", "-C", deps.repoPath, "worktree", "prune"]);
  if (deps.sh(["git", "-C", deps.repoPath, "rev-parse", "--verify", "--quiet", `refs/heads/${row.branch}`]).ok) {
    const del = deps.sh(["git", "-C", deps.repoPath, "branch", "-D", row.branch]);
    if (!del.ok) throw new AppError(`demo-done: git branch -D ${row.branch} failed: ${del.err || "error"}`);
    lines.push(`  branch: deleted ${row.branch}`);
  } else {
    lines.push(`  branch: already deleted (${row.branch})`);
  }
}

/**
 * End a demo: (c) stamp the row `failed` with `demo: <note>` and finish its agent, (a) stop every process whose
 * cwd or binary is inside the worktree (SIGTERM, then SIGKILL after the grace), (b) remove the worktree and delete
 * its `demo/` branch, (d) close the ticket. The row is stamped first so that a run cut short anywhere after it
 * (a failed removal, an interrupt in the grace wait) leaves an ended row, and a second run finishes (a), (b) and
 * (d) and says what was already done. A live row whose worktree is not on this machine is refused: the demo runs
 * elsewhere. A row that never launched (queued, or launching with no thread) has no worktree to clear.
 */
export async function demoDone(row: SpinoffRow, builderId: string, deps: DemoDoneDeps, opts: { note?: string | null | undefined } = {}): Promise<DemoDoneResult> {
  const note = (opts.note ?? "").trim() || "done";
  const lines: string[] = [];
  const live = row.status !== "failed" && row.status !== "merged";
  if (!live && !isDemoEnd(row)) throw new AppError(`demo-done: spinoff #${row.id} (${row.ticket_ref}) is ${row.status} (${row.error ?? "no error"}), not a live or ended demo`);
  const here = existsSync(row.worktree);
  // Only a queued row is surely nowhere: a launching one may have made its worktree on another machine already.
  const unlaunched = row.status === "pending";
  if (live && !here && !unlaunched) {
    throw new AppError(`demo-done: the demo worktree ${row.worktree} is not on this machine. Run ob spinoff demo-done ${row.ticket_ref} on the machine where that path is`);
  }
  if (live) {
    const failed = await deps.stamp({ id: row.id, outcome: "failed", error: demoEndError(note) });
    if (failed) throw new AppError(`demo-done: spinoff #${row.id} was not stamped: ${failed}. Nothing was stopped or removed. Run it again`);
    lines.push(`  row: spinoff #${row.id} stamped failed (${demoEndError(note)})`);
    const fin = await deps.finishAgent(builderId);
    lines.push(fin.error ? `  ⚠ agent ${builderId} was not marked done: ${fin.error} (retry: ob agent done ${builderId})` : `  agent: ${builderId} ${fin.done ? "marked done" : "was not registered"}`);
  } else {
    lines.push(`  already done: spinoff #${row.id} stamped failed (${row.error})`);
  }
  if (here) await stopProcesses(row.worktree, deps, lines);
  else lines.push(`  processes: already stopped (no worktree at ${row.worktree})`);
  removeWorktree(row, deps, lines);
  if (row.demo_before_sha) {
    const before = { ...row, worktree: beforeWorktreeOf(row.worktree), branch: beforeBranchOf(row.branch) };
    if (existsSync(before.worktree)) await stopProcesses(before.worktree, deps, lines);
    else lines.push(`  processes: already stopped (no worktree at ${before.worktree})`);
    removeWorktree(before, deps, lines);
  }
  // Both holders, always: a row queued without a before copy may still have taken nothing, and a release of nothing is a no-op.
  const released = await deps.releaseLeases([demoHolder(row.ticket_ref, "after"), demoHolder(row.ticket_ref, "before")]);
  lines.push(released.length ? `  ports: released ${released.join(", ")}` : "  ports: already released");
  if (await deps.closed()) lines.push(`  already done: ${row.ticket_ref} is closed`);
  else {
    await deps.close(note);
    lines.push(`  ticket: ${row.ticket_ref} closed`);
  }
  const noop = lines.every((l) => l.includes("already"));
  lines.unshift(noop ? `demo ${row.ticket_ref} (spinoff #${row.id}) was already ended; nothing left to do` : `demo ${row.ticket_ref} (spinoff #${row.id}) ended`);
  return { id: row.id, ticket: row.ticket_ref, lines, noop };
}

/** The demo row `demo-done` acts on among a ticket's rows: the live one, else the newest ended one. Pure. */
export function pickDemoRow(rows: SpinoffRow[], ref: string): SpinoffRow {
  const demos = rows.filter(isDemoRow).sort((a, b) => b.id - a.id);
  const live = demos.find((r) => r.status !== "failed" && r.status !== "merged");
  const row = live ?? demos.find(isDemoEnd);
  if (!row) throw new AppError(`demo-done: ${ref} has no demo row (a demo runs on a demo/ branch, dispatched by ob spinoff ${ref} on a ticket tagged demo)`);
  return row;
}
