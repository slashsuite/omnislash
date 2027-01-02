import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { leakCheckFor, obLeaks, renderLeaks, verdictLines, type Leak } from "./clean-repo.ts";
import { checkSubject, type SubjectCheck } from "./conventional-commit.ts";







































interface Revert {
  commit: string;
  subject: string;
  paths: string[];
}

export interface GuardReport {
  ok: boolean;
  head: string;
  against: string;
  /** Paths the land changes on `against`. For a squash, those that differ from it AND changed since the merge base (OB-2176). */
  changed: string[];
  /** Paths that differ from `against` only because `against` changed them after the fork (OB-2176); not checked. */
  mainOnly: number;
  reverts: Revert[];
  /** Paths outside the builder's own diff; empty unless `branch` was given. */
  outside: string[];
  /** The fork point the scope check measured from, when one was used. */
  base: string | null;
  /** The land commit's subject against the Conventional Commits rule (1666). */
  subject: SubjectCheck;
  /** OB-1992: whether the whole clean-repo check ran. `leaks` is what it found, or OmniSlash's verdict lines when it did not. */
  clean: boolean;
  leaks: { where: string; leaks: Leak[] }[];
}

export interface GuardOptions {
  repo: string;
  /** The commit about to be pushed. Default HEAD. */
  head?: string;
  /** What it is pushed onto. Default origin/main. */
  against?: string;
  target?: string;
  mergeOnly?: boolean;
  /** The builder's branch; turns the scope check on. */
  branch?: string;
  /** OB-2176: the land is a three-way squash (a PR merge), so paths only `against` changed since the fork are
   * not checked. Default: on when `branch` is given; off for a plain push, which replaces main's tree. */
  squash?: boolean;
  /** Fork point for the scope check; default merge-base(against, branch). */
  base?: string;
  /** How many commits of `against` history to test for reverts. Default 100. */
  depth?: number;
  /** Commits whose reversal is intended (shas or prefixes). */
  allowRevert?: string[];
  /** The subject the land will carry, when it is not `head`'s own (a `gh pr merge --subject`). */
  subject?: string;
  /** The squash body the land will carry (`gh pr merge --body`); default `head`'s own body. */
  body?: string;
  /** OB-1992: force the clean-repo check on (true) or off (false); default: the origin url says. */
  clean?: boolean;
  /** The `ob project` ref keys (`OB,PS`), so a ref is told from `UTF-8`; without them any `[A-Z]{2,4}-<n>`. */
  keys?: string[];
}

/** Which leak check `repo` gets (OB-1992). Told by its origin url; no origin means it cannot be told, so not checked. */
function checkoutLeakCheck(repo: string): ReturnType<typeof leakCheckFor> {
  const origin = gitOrNull(repo, ["remote", "get-url", "origin"]);
  return origin === null ? "none" : leakCheckFor(origin);
}

const ZERO = /^0+$/;

function git(repo: string, args: string[]): string {
  const p = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (p.status !== 0) throw new Error(`git ${args.join(" ")}: ${(p.stderr || p.error?.message || "failed").trim()}`);
  return p.stdout;
}

function gitOrNull(repo: string, args: string[]): string | null {
  try {
    return git(repo, args).trim() || null;
  } catch {
    return null;
  }
}

function nameOnly(repo: string, a: string, b: string): string[] {
  return git(repo, ["diff", "--name-only", "--no-renames", "-z", a, b]).split("\0").filter(Boolean);
}

/** `git diff-tree --raw -z` for one commit: path -> [old blob | null, new blob | null]. */
function blobChanges(repo: string, commit: string): Map<string, [string | null, string | null]> {
  const out = git(repo, ["diff-tree", "-r", "--no-renames", "--root", "--no-commit-id", "--raw", "-z", commit]);
  const parts = out.split("\0");
  const m = new Map<string, [string | null, string | null]>();

  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!.split(" ");
    const oldSha = meta[2] ?? "";
    const newSha = meta[3] ?? "";
    m.set(parts[i + 1]!, [ZERO.test(oldSha) ? null : oldSha, ZERO.test(newSha) ? null : newSha]);
  }
  return m;
}

/** Pin the fetched tip so a concurrent fetch cannot change the comparison during the guard. */
export function checkTarget(repo: string, target: string, head = "HEAD") {
  const ref = `refs/remotes/origin/${target}`;
  git(repo, ["check-ref-format", `refs/heads/${target}`]);
  git(repo, ["fetch", "--no-tags", "--no-write-fetch-head", "origin", `+refs/heads/${target}:${ref}`]);
  const against = git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
  const sha = git(repo, ["rev-parse", "--verify", "--end-of-options", `${head}^{commit}`]).trim();
  return compareHeads(repo, against, sha);
}

export function compareHeads(repo: string, against: string, sha: string) {
  const r = spawnSync("git", ["-C", repo, "merge-tree", "--write-tree", "--name-only", against, sha], { encoding: "utf8" });
  if (r.error || (r.status !== 0 && r.status !== 1) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})\n/.test(r.stdout)) {
    throw new Error(`mergeability unknown: ${r.error?.message || r.stderr || r.signal || r.status}`);
  }
  return { against, head: sha, conflict: r.status === 1, details: r.stdout.trim() };
}

export function checkLand(opts: GuardOptions): GuardReport {
  const { repo } = opts;
  const head = opts.head ?? "HEAD";
  const against = opts.against ?? "origin/main";
  const depth = opts.depth ?? 100;
  const allow = opts.allowRevert ?? [];
  const tooShort = allow.find((a) => a.length < 7);
  if (tooShort) throw new Error(`--allow-revert '${tooShort}' is too short to name a commit (7+ characters)`);







  const all = nameOnly(repo, against, head);
  const squash = opts.squash ?? Boolean(opts.branch);
  const bases = squash ? (gitOrNull(repo, ["merge-base", "--all", against, head])?.split("\n").filter(Boolean) ?? []) : [];
  const applied = bases.length > 0 ? new Set(bases.flatMap((b) => nameOnly(repo, b, head))) : null;
  const changed = applied ? all.filter((p) => applied.has(p)) : all;
  const mainOnly = all.length - changed.length;
  const changedSet = new Set(changed);
  const blobAt = new Map<string, string | null>();
  const headBlob = (path: string): string | null => {
    if (!blobAt.has(path)) blobAt.set(path, gitOrNull(repo, ["rev-parse", "--verify", "-q", `${head}:${path}`]));
    return blobAt.get(path)!;
  };

  const base = opts.branch ? (opts.base ?? git(repo, ["merge-base", against, opts.branch]).trim()) : null;
  const own = opts.branch && base ? new Set(nameOnly(repo, base, opts.branch)) : new Set<string>();



  const reverts: Revert[] = [];
  const log = git(repo, ["log", "--no-merges", "-n", String(depth), "--format=%H%x09%s", against]);
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha = "", ...rest] = line.split("\t");
    if (allow.some((a) => sha.startsWith(a))) continue;
    const strong: string[] = [];
    const weak: string[] = [];
    for (const [path, [before, after]] of blobChanges(repo, sha)) {
      if (!changedSet.has(path) || before === after) continue;
      if (headBlob(path) !== before) continue;
      (before === null ? weak : strong).push(path);
    }
    if (strong.length > 0) reverts.push({ commit: sha, subject: rest.join("\t"), paths: [...strong, ...weak].sort() });
  }

  const outside = opts.branch ? changed.filter((p) => !own.has(p)) : [];
  const subjectText = opts.subject ?? git(repo, ["log", "-1", "--format=%s", head]).trim();
  const subject = checkSubject(subjectText);

  const check = opts.clean === undefined ? checkoutLeakCheck(repo) : opts.clean ? "all" : "none";
  const clean = check === "all";
  const leaks: GuardReport["leaks"] = [];
  if (check !== "none") {
    const body = opts.body ?? git(repo, ["log", "-1", "--format=%b", head]);
    for (const [where, text] of [["subject", subjectText], ["body", body]] as const) {
      const hits = clean ? obLeaks(text, opts.keys ?? []) : verdictLines(text);
      if (hits.length > 0) leaks.push({ where, leaks: hits });
    }
  }

  const ok = reverts.length === 0 && outside.length === 0 && subject.ok && leaks.length === 0;
  return { ok, head, against, changed, mainOnly, reverts, outside, base, subject, clean, leaks };
}

const SHOW = 12;
const short = (s: string) => s.slice(0, 8);

export function renderReport(r: GuardReport): string {
  if (r.ok) {
    const ok = `land guard: ok: ${r.changed.length} path(s) the land changes on ${r.against}, none undoes a recent commit${r.base ? ", all inside the builder's diff" : ""}${r.mainOnly > 0 ? `, ${r.mainOnly} path(s) only main changed, not the PR's` : ""}, subject is a Conventional Commit${r.clean ? ", nothing of ob in the subject or body" : ""}`;
    return r.subject.warning ? `${ok}\n  warning: ${r.subject.warning}` : ok;
  }
  const lines = [`land guard: REFUSED — ${r.head} cannot land on ${r.against}. Do not push.`];
  if (!r.subject.ok) {
    lines.push(`  subject "${r.subject.subject}" is not a Conventional Commit: ${r.subject.reason}.`);
    lines.push("  Fix: amend it (`git commit --amend`), or pass a conforming `--subject \"<type>(PS-12): <subject>\"` for a PR squash, then rerun the guard.");
  }
  if (r.leaks.length > 0) {
    lines.push(r.clean ? "  this is a clean repo (not OmniSlash), and the squash carries ob:" : "  OmniSlash is public, and the squash carries a verdict line:");
    for (const l of r.leaks) lines.push(...renderLeaks(l.where, l.leaks).map((x) => `  ${x}`));
    lines.push(
      r.clean
        ? "  Fix: a `<type>(<area>): <subject>` subject with no ref and a plain body (`--subject`, `--body`), then rerun the guard."
        : "  Fix: take the line out (amend the commit, or pass `--subject` and `--body`) and record the verdict on the row with `ob spinoff state`, then rerun the guard.",
    );
  }
  for (const v of r.reverts) {
    lines.push(`  reverts ${short(v.commit)} ${v.subject}`);
    for (const p of v.paths.slice(0, SHOW)) lines.push(`    ${p}`);
    if (v.paths.length > SHOW) lines.push(`    … ${v.paths.length - SHOW} more`);
  }
  if (r.outside.length > 0) {
    lines.push(`  touches ${r.outside.length} path(s) outside the builder's own diff (${short(r.base ?? "")}..branch):`);
    for (const p of r.outside.slice(0, SHOW)) lines.push(`    ${p}`);
    if (r.outside.length > SHOW) lines.push(`    … ${r.outside.length - SHOW} more`);
  }
  if (r.reverts.length > 0 || r.outside.length > 0) lines.push(
    "  Inspect the diff for unintended rollbacks or paths outside the original scope.",
    "  A soft reset, commit-tree or whole-tree checkout can restore stale files. Rebuild the intended",
    "  changes in a fresh checkout of the target and verify the diff before trying again.",
    "  For a deliberate revert, pass --allow-revert <sha>.",
  );
  return lines.join("\n");
}

export function parseArgs(argv: string[]): GuardOptions {
  const o: GuardOptions = { repo: process.cwd(), allowRevert: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${a} needs a value`);
      return x;
    };
    if (a === "--repo") o.repo = v();
    else if (a === "--head") o.head = v();
    else if (a === "--target") o.target = v();
    else if (a === "--merge-only") o.mergeOnly = true;
    else if (a === "--against") o.against = v();
    else if (a === "--branch") o.branch = v();
    else if (a === "--base") o.base = v();
    else if (a === "--depth") o.depth = Number(v());
    else if (a === "--subject") o.subject = v();
    else if (a === "--body") o.body = v();
    else if (a === "--body-file") o.body = readFileSync(v(), "utf8");
    else if (a === "--keys") o.keys = v().split(",").map((k) => k.trim()).filter(Boolean);
    else if (a === "--clean") o.clean = true;
    else if (a === "--squash") o.squash = true;
    else if (a === "--allow-revert") o.allowRevert!.push(...v().split(",").filter(Boolean));
    else throw new Error(`unknown argument '${a}'`);
  }
  return o;
}

/** What `ob night status --json` gave the guard: its exit code (null when it did not exit), its stdout, a spawn error. */
export interface NightStatusRun {
  status: number | null;
  stdout: string;
  error?: string | undefined;
}

export type NightDecision = { kind: "refuse"; line: string } | { kind: "go" } | { kind: "warn"; line: string };

function localHhmm(iso: unknown): string {
  const at = typeof iso === "string" ? new Date(iso) : null;
  if (!at || !Number.isFinite(at.getTime())) return "morning";
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/**
 * The good-night lock's say on a land. `ob night status` exits 0 when the lock is on (refuse), 1 when it is off (go
 * on); anything else (ob missing, a timeout, exit 2 or 3) is an unread lock, which warns and goes on: an outage must
 * never block a land. Pure.
 */
export function nightDecision(run: NightStatusRun): NightDecision {
  if (run.status === 0) {
    let until: unknown = null;
    try {
      until = (JSON.parse(run.stdout) as { until?: unknown }).until;
    } catch {

    }
    return { kind: "refuse", line: `land-guard: good night is on until ${localHhmm(until)}; no landing tonight` };
  }
  if (run.status === 1) return { kind: "go" };
  const why = run.error ?? (run.status === null ? "it did not exit" : `it exited ${run.status}`);
  return { kind: "warn", line: `land-guard: warning: could not read the good-night lock (${why}); going on` };
}

/** The seam: run `ob night status --json` with a 5 second cap. `OB_BIN` names the binary, `ob` on PATH otherwise. */
function runNightStatus(bin: string = process.env.OB_BIN || "ob"): NightStatusRun {
  const p = spawnSync(bin, ["night", "status", "--json"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] });
  return { status: p.status, stdout: p.stdout ?? "", error: p.error?.message };
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const night = opts.mergeOnly ? { kind: "go" as const } : nightDecision(runNightStatus());
    if (night.kind === "refuse") {
      console.error(night.line);
      process.exit(1);
    }
    if (night.kind === "warn") console.error(night.line);
    if (opts.target !== undefined || opts.mergeOnly || opts.branch || opts.squash) {
      if (opts.against !== undefined) throw new Error("use --target <branch> for a PR comparison");
      const target = opts.target ?? "main";
      const result = checkTarget(opts.repo, target, opts.head);
      if (result.conflict) {
        console.error(`merge conflict with ${target} at ${result.against}:\n${result.details}`);
        process.exit(1);
      }
      console.log(`${result.head} merges cleanly into ${target} at ${result.against}`);
      if (opts.mergeOnly) process.exit(0);
      opts.against = result.against;
      opts.head = result.head;
    }
    const report = checkLand(opts);
    const out = renderReport(report);
    if (report.ok) console.log(out);
    else console.error(out);
    process.exit(report.ok ? 0 : 1);
  } catch (e) {
    console.error(`land guard: could not check — ${(e as Error).message}`);
    process.exit(2);
  }
}
