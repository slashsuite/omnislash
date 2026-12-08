// `ob spinoff sweep`: the keep or delete table, then the runner on real temp repos. HOME is never read here: every run
// is given its own home folder, so a checkout under the developer's ~/dev cannot be reached.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { T3Error, type T3Thread } from "../../../apps/cli/src/t3/client.ts";
import { inside } from "../../../apps/cli/src/t3/worktree-threads.ts";
import type { LiveRow, SpinoffLive } from "../src/spinoff-live.ts";
import {
  __setSweepProcesses,
  __setSweepPrs,
  decideWorktree,
  parseWorktrees,
  planSweep,
  prStateFor,
  renderWorktreeSweep,
  sweepArgs,
  sweepWorktrees,
  type KeepRule,
  type PrState,
  type ProcessTable,
  type SweepFacts,
  type SweepOptions,
  type SweepPr,
  type SweepRowFact,
  type SweepSource,
  type SweepWorktree,
} from "../src/worktree-sweep.ts";

// --- the table ---------------------------------------------------------------

const tree = (over: Partial<SweepWorktree> = {}): SweepWorktree => ({ path: "/w/a", listed: "/w/a", branch: "a", isMain: false, midway: null, locked: null, symlink: false, missing: false, repo: "/r", ...over });
const row = (status: string, over: Partial<SweepRowFact> = {}): SweepRowFact => ({ id: 1, ticket_ref: "APP-12", status, repo: "/r", branch: "a", places: ["/w/a"], trial_leg: null, handed_off_at: null, pr: "unreadable", ...over });
const facts = (over: Partial<SweepFacts> = {}): SweepFacts => ({ cwd: "/r", checkouts: ["/r"], rows: [], threads: [], leases: [], processes: [], ...over });
const bound = (hold: string | null, path = "/w/a") => ({ threadId: "t1", title: "work", path, settled: false, hold });
const handed = (pr: PrState) => facts({ rows: [row("ready-for-gate", { pr })] });

describe("decideWorktree", () => {
  // Landed and failed (abandoned) rows are not live, so the live read never returns them: they are the "no row" case,
  // and apps/cli/test/worktree-sweep-cli.test.ts stores one of each.
  const table: Array<[string, SweepWorktree, SweepFacts, KeepRule | null]> = [
    ["the main checkout", tree({ isMain: true }), facts(), "main"],
    ["a linked worktree a project is configured with", tree(), facts({ checkouts: ["/w/a"] }), "checkout"],
    ["a worktree holding a configured checkout", tree(), facts({ checkouts: ["/w/a/inner"] }), "checkout"],
    ["the worktree the command runs from", tree(), facts({ cwd: "/w/a/apps" }), "cwd"],
    ["a worktree whose path is a symlink", tree({ symlink: true }), facts(), "symlink"],
    ["a locked worktree", tree({ locked: "" }), facts(), "locked"],
    ["a queued row", tree(), facts({ rows: [row("pending")] }), "row"],
    ["a launching row", tree(), facts({ rows: [row("launching")] }), "row"],
    ["a building row", tree(), facts({ rows: [row("launched")] }), "row"],
    ["a handed-off row, PR open", tree(), handed("open"), "row"],
    ["a handed-off row, no PR", tree(), handed("none"), "row"],
    ["a handed-off row, PR unreadable", tree(), handed("unreadable"), "row"],
    ["a handed-off row, PR merged", tree(), handed("merged"), null],
    ["a handed-off row, PR closed", tree(), handed("closed"), null],
    ["a building row on a merged branch", tree(), facts({ rows: [row("launched", { pr: "merged" })] }), "row"],
    ["a live row on a worktree inside it", tree(), facts({ rows: [row("launched", { branch: "x", places: ["/w/a/inner"] })] }), "row"],
    ["no row", tree(), facts(), null],
    ["a detached head, no row", tree({ branch: null }), facts(), null],
    ["a detached head, matched by path", tree({ branch: null }), facts({ rows: [row("launched")] }), "row"],
    ["a row matched by branch, its path from another machine", tree(), facts({ rows: [row("launched", { places: ["/Users/x/a"] })] }), "row"],
    ["a detached head in the middle of a rebase of the row's branch", tree({ branch: null, midway: "a" }), facts({ rows: [row("launched", { places: [] })] }), "row"],
    ["the same branch in another repo", tree(), facts({ rows: [row("launched", { places: ["/x"], repo: "/other" })] }), null],
    ["the same branch, the row's repo unknown here", tree(), facts({ rows: [row("launched", { places: [], repo: null })] }), "row"],
    ["two rows, one live", tree(), facts({ rows: [row("ready-for-gate", { pr: "merged" }), row("launched", { id: 2 })] }), "row"],
    ["two rows, both over", tree(), facts({ rows: [row("ready-for-gate", { pr: "merged" }), row("ready-for-gate", { id: 2, pr: "closed" })] }), null],
    ["a running thread", tree(), facts({ threads: [bound("it is running")] }), "thread"],
    ["a running thread in a folder of it", tree(), facts({ threads: [bound("it is running", "/w/a/apps")] }), "thread"],
    ["an idle thread", tree(), facts({ threads: [bound(null)] }), null],
    ["a running thread next door", tree(), facts({ threads: [bound("it is running", "/w/ab")] }), null],
    ["a live lease", tree(), facts({ leases: [{ path: "/w/a", holder: "app-12", expired: false }] }), "lease"],
    ["an expired lease", tree(), facts({ leases: [{ path: "/w/a", holder: "app-12", expired: true }] }), null],
    ["a process inside it", tree(), facts({ processes: [{ pid: 7, paths: ["/usr/bin", "/w/a/bin/x"] }] }), "process"],
    ["a missing folder", tree({ missing: true }), facts(), "missing"],
    ["a missing folder with a live row", tree({ missing: true }), facts({ rows: [row("launched")] }), "row"],
    ["a process next door", tree(), facts({ processes: [{ pid: 7, paths: ["/w/ab"] }] }), null],
  ];
  for (const [name, wt, f, keep] of table) {
    test(`${name}: ${keep ?? "deleted"}`, () => expect(decideWorktree(wt, f).keep).toBe(keep));
  }

  test("a kept row's line says how to end it", () => {
    expect(decideWorktree(tree(), handed("open")).reason).toBe("spinoff #1 APP-12 is handed-off, its PR is open (if it is over: ob spinoff reconcile, or ob spinoff abandon APP-12)");
  });

  test("a worktree around a kept one is kept", () => {
    const plan = planSweep([tree(), tree({ path: "/w/a/in", branch: "b", locked: "" }), tree({ path: "/w/c", branch: "c" })], facts());
    expect(plan.map((d) => d.keep)).toEqual(["contains", "locked", null]);
  });
});

describe("the parsers", () => {
  test("inside stops at a folder boundary", () => {
    expect([inside("/a", "/a"), inside("/a", "/a/b"), inside("/a", "/ab"), inside("/", "/x")]).toEqual([true, true, false, true]);
  });

  test("git's list: a branch with a slash, a detached head, a lock with and without a reason, a newline in a path", () => {
    const z = ["worktree /r\0HEAD 1\0branch refs/heads/main", "worktree /w/a\nb\0HEAD 1\0branch refs/heads/x/y\0locked", "worktree /w/c\0HEAD 1\0detached\0locked busy now"].map((r) => `${r}\0\0`).join("");
    expect(parseWorktrees(z)).toEqual([
      { path: "/r", branch: "main", locked: null },
      { path: "/w/a\nb", branch: "x/y", locked: "" },
      { path: "/w/c", branch: null, locked: "busy now" },
    ]);
    expect(parseWorktrees("")).toEqual([]);
  });

  test("a handed-off row's PR state", () => {
    const pr = (state: string, over: Partial<SweepPr> = {}): SweepPr => ({ state, headRefName: "a", isCrossRepository: false, closedAt: state === "OPEN" ? null : "2026-12-02T00:00:00Z", ...over });
    const of = (prs: SweepPr[] | null, handed_off_at: string | null = "2026-12-01T00:00:00Z") => prStateFor({ branch: "a", handed_off_at }, prs);
    expect(of(null)).toBe("unreadable");
    expect(of([])).toBe("none");
    expect(of([pr("OPEN")])).toBe("open");
    expect(of([pr("MERGED")])).toBe("merged");
    expect(of([pr("CLOSED")])).toBe("closed");
    expect(of([pr("MERGED"), pr("OPEN")])).toBe("open");
    expect(of([pr("CLOSED"), pr("MERGED")])).toBe("merged");
    // Not this row's: another branch, a fork's branch of the same name, one that ended before the handoff.
    expect(of([pr("MERGED", { headRefName: "b" }), pr("MERGED", { isCrossRepository: true }), pr("MERGED", { closedAt: "2026-11-01T00:00:00Z" })])).toBe("none");
    // A handoff whose time is not known ends nothing.
    expect(of([pr("MERGED")], null)).toBe("none");
  });

  test("an argument that looks like a narrower sweep is refused, never ignored", () => {
    expect(sweepArgs({ args: ["sweep"], flags: { project: "app", "dry-run": true } })).toEqual({ project: "app", dryRun: true });
    expect(() => sweepArgs({ args: ["sweep", "app"], flags: {} })).toThrow("takes no argument");
    expect(() => sweepArgs({ args: ["sweep"], flags: { repo: "app" } })).toThrow("no --repo");
    expect(() => sweepArgs({ args: ["sweep"], flags: { project: " " } })).toThrow("--project needs");
  });
});

// --- the runner --------------------------------------------------------------

let home: string;
let t3: FakeT3Install;
let restores: Array<() => void>;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "worktree-sweep-")));
  t3 = installFakeT3([join(home, "dev", "fixture")]);
  restores = [t3.restore, __setSweepProcesses(async () => []), __setSweepPrs(async () => null)];
});
afterEach(() => {
  for (const r of restores.reverse()) r();
  rmSync(home, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[key];
  const p = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { env });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}

/** A repo at `<home>/dev/<name>` with one commit. */
function repo(name = "fixture", branch = "main"): string {
  const at = join(home, "dev", name);
  mkdirSync(at, { recursive: true });
  git(at, "init", "-q", "-b", branch);
  git(at, "commit", "-q", "--allow-empty", "-m", "one");
  return at;
}

/** A worktree of `main` on a new branch `name`, anywhere under home. */
function worktree(main: string, name: string, at = join(home, "wt", name)): string {
  git(main, "worktree", "add", "-q", "-b", name, at);
  return at;
}

const branches = (main: string) => git(main, "branch", "--format=%(refname:short)").trim().split("\n").filter((b) => !b.startsWith("("));
const liveRow = (branch: string, over: Partial<LiveRow> = {}): LiveRow => ({ id: 1, ticket_ref: "APP-12", status: "launched", repo: "fixture", branch, worktree: join(home, "wt", branch), trial_leg: null, handed_off_at: "2026-12-01T00:00:00Z", ...over });
const thread = (id: string, worktreePath: string, over: Partial<T3Thread> = {}): T3Thread => ({
  threadId: id,
  projectId: "proj-0",
  title: id,
  status: "idle",
  worktreePath,
  branch: null,
  settled: false,
  archived: false,
  model: "m",
  providerInstanceId: "claudeAgent",
  activeRunId: null,
  latestRunId: null,
  pendingRequestCount: 0,
  ...over,
});

interface FakeSource extends SweepSource {
  now: SpinoffLive;
  released: string[];
  done: string[];
}

function source(now: Partial<SpinoffLive> = {}, over: Partial<SweepSource> = {}, projects = ["fixture"]): FakeSource {
  const s: FakeSource = {
    now: { spinoffs: [], leases: [], role_threads: [], agents: [], ...now },
    released: [],
    done: [],
    label: "the store",
    swept: true,
    live: async () => s.now,
    projects: async () => projects.map((p) => ({ id: p, name: p, git_remote: null, key: null, status: "active" })),
    checkouts: async () => ({}),
    releaseExpired: async (r) => (s.released.push(r), true),
    agentDone: async (id) => (s.done.push(id), null),
    ...over,
  };
  return s;
}

const sweep = (sources: SweepSource[], over: Partial<SweepOptions> = {}) => sweepWorktrees({ sources, t3: async () => t3.seam, cwd: home, home, ...over });
const paths = (list: Array<{ path: string }>) => list.map((l) => l.path).sort();

describe("sweepWorktrees on real repos", () => {
  test("deletes a dirty, unpushed worktree with its branch, keeps a live one, and leaves what a symlink points at", async () => {
    const main = repo();
    const cache = join(home, "cache");
    mkdirSync(cache);
    writeFileSync(join(cache, "big"), "kept");
    const gone = worktree(main, "gone");
    writeFileSync(join(gone, "committed"), "x");
    git(gone, "add", "committed");
    git(gone, "commit", "-q", "-m", "unpushed");
    writeFileSync(join(gone, "untracked"), "x");
    symlinkSync(cache, join(gone, "node_modules"));
    const detached = join(home, "scratch", "detached");
    git(main, "worktree", "add", "-q", "--detach", detached);
    const live = worktree(main, "live");
    const loose = join(home, "wt", "loose");
    mkdirSync(loose);

    const planned = await sweep([source({ spinoffs: [liveRow("live")] })], { dryRun: true });
    expect(paths(planned.removed)).toEqual([detached, gone].sort());
    expect([existsSync(gone), existsSync(detached), branches(main)]).toEqual([true, true, ["gone", "live", "main"]]);

    const r = await sweep([source({ spinoffs: [liveRow("live")] })]);
    expect(paths(r.removed)).toEqual([detached, gone].sort());
    expect(r.kept.map((k) => [k.path, k.rule])).toEqual([[main, "main"], [live, "row"]]);
    expect([existsSync(gone), existsSync(detached), existsSync(live), existsSync(loose), existsSync(join(cache, "big"))]).toEqual([false, false, true, true, true]);
    expect(branches(main)).toEqual(["live", "main"]);
    expect(r.projects).toEqual([{ project: "fixture", checkout: main, removed: 2, kept: 2, failed: 0 }]);
    expect(renderWorktreeSweep(r)).toContain("total: 2 deleted, 2 kept, 0 failed");
  });

  test("after a delete: the expired lease is released, the agent marked done, the idle thread settled; a failure there is a warning", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    t3.threads.push(thread("idle-a", a));
    const s = source({
      leases: [{ resource: `worktree:${a}`, holder: "app-12", expired: true }],
      agents: [{ id: "app-12", worktree: a }, { id: "app-13", worktree: b }],
    });
    s.agentDone = async (id) => (id === "app-13" ? "host said no" : (s.done.push(id), null));
    const r = await sweep([s]);
    expect([s.released, s.done, t3.threads[0]!.settled]).toEqual([[`worktree:${a}`], ["app-12"], true]);
    expect([existsSync(a), existsSync(b)]).toEqual([false, false]);
    expect(r.removed.find((l) => l.path === b)!.warnings).toEqual(["agent app-13 not marked done: host said no"]);
  });

  test("a lease and an agent recorded through a symlinked folder are found after the delete", async () => {
    const a = worktree(repo(), "a");
    symlinkSync(join(home, "wt"), join(home, "link"));
    const via = join(home, "link", "a");
    const s = source({ leases: [{ resource: `worktree:${via}`, holder: "app-12", expired: true }], agents: [{ id: "app-12", worktree: via }] });
    expect(paths((await sweep([s])).removed)).toEqual([a]);
    expect([s.released, s.done]).toEqual([[`worktree:${via}`], ["app-12"]]);
  });

  test("before a delete only the threads of that worktree, and those above them, are read again", async () => {
    const main = repo();
    const a = worktree(main, "a");
    const kept = worktree(main, "kept");
    t3.threads.push(thread("parent", main), thread("child", a, { parentThreadId: "parent" }), ...["x", "y", "z"].map((id) => thread(id, kept)));
    const asked: string[] = [];
    const read: typeof t3.seam.read = (id, o) => (asked.push(id), t3.seam.read(id, o));
    const s = source({ spinoffs: [liveRow("kept")] });
    const r = await sweep([s], { t3: async () => ({ ...t3.seam, read }) });
    expect([paths(r.removed), asked.sort()]).toEqual([[a], ["child", "child", "parent", "parent", "x", "y", "z"]]);
  });

  test("keeps a live lease, a locked worktree, a running thread, a thread with a question and an idle role run", async () => {
    const main = repo();
    for (const n of ["leased", "locked", "running", "asking", "role", "idle"]) worktree(main, n);
    const at = (n: string) => join(home, "wt", n);
    git(main, "worktree", "lock", at("locked"));
    t3.threads.push(
      thread("running", at("running"), { status: "running", activeRunId: "r1" }),
      thread("asking", at("asking"), { pendingRequestCount: 1 }),
      thread("role", at("role")),
      thread("idle", at("idle")),
    );
    const s = source({ leases: [{ resource: `worktree:${at("leased")}`, holder: "app-12", expired: false }], role_threads: ["role"] });
    const r = await sweep([s]);
    expect(paths(r.removed)).toEqual([at("idle")]);
    expect(Object.fromEntries(r.kept.map((k) => [k.branch, k.rule]))).toEqual({ main: "main", leased: "lease", locked: "locked", running: "thread", asking: "thread", role: "thread" });
    expect(s.released).toEqual([]);
  });

  test("a settled thread that still runs keeps its worktree", async () => {
    const a = worktree(repo(), "a");
    t3.threads.push(thread("t", a, { settled: true, status: "running", activeRunId: "r1" }));
    expect((await sweep([source()])).removed).toEqual([]);
  });

  test("a thread T3 lists with no settled field is read: a running one keeps its worktree", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    t3.threads.push(thread("t", a, { status: "running", activeRunId: "r1" }), thread("u", b));
    const list: typeof t3.seam.list = async (o) => {
      const page = await t3.seam.list(o);
      return { ...page, threads: page.threads.map(({ settled: _, ...t }) => t as typeof t & { settled: boolean }) };
    };
    expect(paths((await sweep([source()], { t3: async () => ({ ...t3.seam, list }) })).removed)).toEqual([b]);
  });

  test("a settled, idle thread with a question waiting keeps its worktree, however old it is; a provider's own subagent is not read", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    t3.threads.push(thread("asking", a, { settled: true, pendingRequestCount: 1 }), ...["native", "done"].map((id) => thread(id, b, { settled: true })));
    const extra: Record<string, object> = { asking: { updatedAt: "2020-01-01T00:00:00Z" }, native: { creationSource: "provider", relationshipToParent: "subagent" } };
    const list: typeof t3.seam.list = async (o) => {
      const page = await t3.seam.list(o);
      return { ...page, threads: page.threads.map((t) => ({ ...t, updatedAt: new Date().toISOString(), ...extra[t.threadId] })) };
    };
    const asked: string[] = [];
    const read: typeof t3.seam.read = (id, o) => (asked.push(id), t3.seam.read(id, o));
    for (const dryRun of [true, false]) {
      const r = await sweep([source()], { dryRun, t3: async () => ({ ...t3.seam, list, read }) });
      expect([paths(r.removed), r.kept.map((k) => k.rule).sort()]).toEqual([[b], ["main", "thread"]]);
    }
    expect([...new Set(asked)].sort()).toEqual(["asking", "done"]);
  });

  test("a real process inside a worktree keeps it", async () => {
    restores.splice(1, 1)[0]!();
    const main = repo();
    const [busy, quiet] = [worktree(main, "busy"), worktree(main, "quiet")];
    const p = Bun.spawn(["sleep", "60"], { cwd: busy });
    try {
      const r = await sweep([source()]);
      expect(paths(r.removed)).toEqual([quiet]);
      expect(r.kept.find((k) => k.path === busy)!.reason).toBe(`process ${p.pid} runs in it`);
    } finally {
      p.kill();
      await p.exited;
    }
  });

  test("a merged PR ends a handed-off row, an open one does not, with one read per repo", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    const asked: string[] = [];
    restores.push(
      __setSweepPrs(async (at) => {
        asked.push(at);
        return [{ state: "MERGED", headRefName: "a", isCrossRepository: false, closedAt: "2026-12-02T00:00:00Z" }, { state: "OPEN", headRefName: "b", isCrossRepository: false, closedAt: null }];
      }),
    );
    const r = await sweep([source({ spinoffs: [liveRow("a", { status: "ready-for-gate" }), liveRow("b", { id: 2, status: "ready-for-gate" })] })]);
    expect([paths(r.removed), existsSync(b), asked]).toEqual([[a], true, [main]]);
  });

  test("never deletes main, master or origin/HEAD's branch, nor a configured checkout that is itself a worktree", async () => {
    const main = repo("fixture", "work");
    git(main, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    git(main, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    for (const n of ["main", "master", "trunk", "topic"]) worktree(main, n);
    const configured = worktree(main, "configured");
    const s = source({}, { checkouts: async () => ({ fixture: configured }) });
    const r = await sweep([s]);
    expect(branches(main)).toEqual(["configured", "main", "master", "trunk", "work"]);
    expect(Object.fromEntries(r.removed.map((l) => [l.branch, l.branch_deleted]))).toEqual({ main: false, master: false, topic: true, trunk: false });
    expect(r.kept.find((k) => k.path === configured)!.rule).toBe("checkout");
  });

  test("a project in a team folder is swept like one in ~/dev; its checkout and the team's home stay", async () => {
    const teamHome = repo("crew/home");
    git(teamHome, "config", "ob.team", "crew");
    const main = repo("crew/fixture");
    const gone = worktree(main, "gone", join(home, "dev", "crew", "fixture.gone"));
    // A team's home that is inside a doomed worktree keeps it.
    const around = worktree(main, "around", join(home, "dev", "boat"));
    git(repo("boat/home"), "config", "ob.team", "boat");
    const res = await sweep([source()]);
    expect(paths(res.removed)).toEqual([gone]);
    expect([gone, main, teamHome, around, join(around, "home")].map((p) => existsSync(p))).toEqual([false, true, true, true, true]);
    expect(branches(main)).toEqual(["around", "main"]);
  });

  test("every place a project's checkout can be stays, not only the one found", async () => {
    for (const team of ["boat", "crew"]) git(repo(`${team}/home`), "config", "ob.team", team);
    const at = (...to: string[]) => join(home, "dev", ...to);
    const dirty = (path: string) => (writeFileSync(join(path, "dirty"), "x"), join(path, "dirty"));
    // ~/dev/one is a worktree of the team's checkout.
    const one = repo("boat/one");
    const loose = dirty(worktree(one, "loose", at("one")));
    // The second team's copy is a worktree of the first's.
    const two = repo("boat/two");
    const copy = dirty(worktree(two, "copy", at("crew", "two")));
    // ~/dev/three links to a main checkout inside another project's worktree.
    repo("boat/three");
    const other = repo("other");
    const around = worktree(other, "around");
    git(around, "init", "-q", "-b", "main", "three");
    symlinkSync(join(around, "three"), at("three"));
    const linked = dirty(join(around, "three"));
    for (const [project, main, file, branch] of [["one", one, loose, "loose"], ["two", two, copy, "copy"], ["other", other, linked, "around"]] as const) {
      const r = await sweep([source({}, {}, ["one", "two", "three", "other"])], { project });
      expect([project, r.removed, r.failed, r.kept.map((k) => k.rule).sort(), existsSync(file), branches(main)]).toEqual([project, [], [], ["checkout", "main"], true, [branch, "main"].sort()]);
    }
  });

  test("the worktree the command runs from is kept", async () => {
    const a = worktree(repo(), "a");
    expect((await sweep([source()], { cwd: a })).removed).toEqual([]);
  });

  test("a worktree inside a doomed one: both go, and the outer one stays when the inner one does", async () => {
    const main = repo();
    const outer = worktree(main, "outer");
    const inner = worktree(main, "inner", join(outer, ".worktrees", "inner"));
    const held = await sweep([source({ spinoffs: [liveRow("inner", { worktree: null })] })]);
    expect(held.kept.map((k) => k.rule).sort()).toEqual(["contains", "main", "row"]);
    expect(paths((await sweep([source()])).removed)).toEqual([outer, inner].sort());
  });

  test("a worktree whose folder is already gone is kept, with its record and its branch", async () => {
    const main = repo();
    const a = worktree(main, "a");
    rmSync(a, { recursive: true });
    for (const dryRun of [true, false]) {
      const r = await sweep([source()], { dryRun });
      expect([r.removed, r.failed, r.kept.map((k) => [k.path, k.rule]), branches(main)]).toEqual([[], [], [[main, "main"], [a, "missing"]], ["a", "main"]]);
    }
    expect(git(main, "worktree", "list")).toContain(a);
  });

  test("a checkout and its worktrees moved by hand, swept from one of them: every record and branch stays", async () => {
    git(repo("crew/home"), "config", "ob.team", "crew");
    const main = repo();
    const names = ["clean", "dirty", "unpushed"];
    const old = names.map((n) => worktree(main, n, join(home, "dev", `fixture.${n}`)));
    writeFileSync(join(old[1]!, "file"), "x");
    git(old[2]!, "commit", "-q", "--allow-empty", "-m", "unpushed");
    const to = (n: string) => join(home, "dev", "crew", n);
    renameSync(main, to("fixture"));
    for (const [i, n] of names.entries()) renameSync(old[i]!, to(`fixture.${n}`));
    const r = await sweep([source()], { cwd: to("fixture.clean") });
    expect([r.removed, r.failed, branches(to("fixture"))]).toEqual([[], [], ["clean", "dirty", "main", "unpushed"]]);
    // The records still work: git finds each worktree again.
    git(to("fixture"), "worktree", "repair", ...names.map((n) => to(`fixture.${n}`)));
    expect(names.map((n) => git(to(`fixture.${n}`), "branch", "--show-current").trim())).toEqual(names);
    expect(git(to("fixture.dirty"), "status", "--porcelain").trim()).toBe("?? file");
  });

  test("a folder git will not take for the worktree is a failed line with git's message, and is left with its branch", async () => {
    const main = repo();
    const at = (n: string) => join(home, "wt", n);
    // No .git file; a clone; an ordinary folder with a clone inside; another repo's worktree; a folder now reached through a symlink.
    for (const n of ["bare", "clone", "plain", "foreign"]) worktree(main, n);
    const far = worktree(main, "far", join(home, "old", "far"));
    rmSync(join(at("bare"), ".git"));
    rmSync(join(at("clone"), ".git"));
    git(at("clone"), "init", "-q");
    rmSync(at("plain"), { recursive: true });
    mkdirSync(join(at("plain"), "inner"), { recursive: true });
    git(join(at("plain"), "inner"), "init", "-q");
    rmSync(at("foreign"), { recursive: true });
    worktree(repo("elsewhere"), "foreign", at("foreign"));
    rmSync(join(home, "old"), { recursive: true });
    mkdirSync(join(home, "new", "far"), { recursive: true });
    writeFileSync(join(home, "new", "far", "mine"), "kept");
    symlinkSync(join(home, "new"), join(home, "old"));
    const r = await sweep([source()]);
    expect([r.removed, r.failed.length, r.failed.filter((f) => !f.error.includes("validation failed, cannot remove working tree"))]).toEqual([[], 5, []]);
    expect([at("bare"), join(at("clone"), ".git"), join(at("plain"), "inner", ".git"), join(at("foreign"), ".git"), join(far, "mine")].map((p) => existsSync(p))).toEqual([true, true, true, true, true]);
    expect(branches(main).length).toBe(6);
  });

  test("a live row with a relative path keeps its worktree in the middle of a rebase", async () => {
    const main = repo();
    const at = join(home, "dev", "fixture.app-12");
    const stop = (path: string, branch: string) => {
      writeFileSync(join(path, "f"), branch);
      git(path, "add", "f");
      git(path, "commit", "-q", "-m", branch);
      expect(() => git(path, "rebase", "main")).toThrow();
      expect(git(path, "branch", "--show-current").trim()).toBe("");
    };
    worktree(main, "a", at);
    const adopted = worktree(main, "b");
    writeFileSync(join(main, "f"), "main");
    git(main, "add", "f");
    git(main, "commit", "-q", "-m", "main");
    stop(at, "a");
    stop(adopted, "b");
    for (const status of ["pending", "launching"]) {
      const r = await sweep([source({ spinoffs: [liveRow("a", { status, worktree: "fixture.app-12" }), liveRow("b", { id: 2, ticket_ref: "APP-13", status, worktree: "fixture.app-13" })] })]);
      expect([r.removed, r.failed, existsSync(at), existsSync(adopted)]).toEqual([[], [], true, true]);
    }
    // The launch names the folder after the ref, whatever short name the row holds.
    rmSync(join(git(at, "rev-parse", "--absolute-git-dir").trim(), "rebase-merge"), { recursive: true });
    expect(paths((await sweep([source({ spinoffs: [liveRow("a", { status: "pending", worktree: "x" })] })])).removed)).toEqual([adopted]);
  });

  test("a configured checkout that is a worktree stays, with its branch, when its .git file is gone", async () => {
    const main = repo();
    const configured = worktree(main, "configured");
    const guessed = worktree(main, "guessed", join(home, "dev", "second"));
    for (const p of [configured, guessed]) rmSync(join(p, ".git"));
    const r = await sweep([source({}, { checkouts: async () => ({ other: configured }) }, ["fixture", "second"])]);
    expect([r.removed, r.failed, r.kept.map((k) => k.rule).sort(), existsSync(configured), existsSync(guessed)]).toEqual([[], [], ["checkout", "checkout", "main"], true, true]);
    expect(branches(main)).toEqual(["configured", "guessed", "main"]);
  });

  test("another repo's worktree made inside a doomed one after the plan keeps it", async () => {
    for (const when of ["processes", "rows"]) {
      const outer = worktree(repo(`f-${when}`), "outer", join(home, "wt", when));
      const other = repo(`o-${when}`);
      const inner = join(outer, "inner");
      const s = source({}, {}, [`f-${when}`, `o-${when}`]);
      let reads = 0;
      const add = (at: number) => {
        if (++reads === at) worktree(other, "inner", inner);
      };
      // The last process read, and the last rows read, before the delete.
      const restore = __setSweepProcesses(async () => {
        if (when === "processes") add(2);
        return [];
      });
      if (when === "rows") s.live = async () => (add(4), s.now);
      const r = await sweep([s], { project: `f-${when}` });
      restore();
      expect([when, r.removed, r.kept.map((k) => k.rule).sort(), existsSync(inner)]).toEqual([when, [], ["contains", "main"], true]);
    }
  });

  test("a worktree inside a doomed one keeps it when its repo cannot be listed, in a dry run too", async () => {
    const main = repo();
    const outer = worktree(main, "outer");
    const alone = worktree(main, "alone");
    const other = repo("other");
    const inner = worktree(other, "inner", join(outer, "node_modules", "inner"));
    const s = source({}, {}, ["fixture", "other"]);
    const breaks = [() => writeFileSync(join(other, ".git", "HEAD"), "broken"), () => rmSync(join(other, ".git"), { recursive: true })];
    for (const broken of breaks) {
      broken();
      const r = await sweep([s], { project: "fixture", dryRun: true });
      expect([paths(r.removed), r.kept.map((k) => k.rule).sort()]).toEqual([[alone], ["contains", "main"]]);
    }
    const r = await sweep([s], { project: "fixture" });
    expect([paths(r.removed), existsSync(inner)]).toEqual([[alone], true]);
  });

  test("a worktree of a repo ob does not list keeps the doomed one around it, in a dry run too", async () => {
    const main = repo();
    const alone = worktree(main, "alone");
    // Deep in node_modules, and inside the .git folder of a clone.
    const deep = worktree(main, "deep");
    const clone = worktree(main, "clone");
    const unlisted = repo("unlisted");
    git(clone, "init", "-q", "copy");
    const inner = [worktree(unlisted, "in", join(deep, "node_modules", "x", "in")), worktree(unlisted, "in2", join(clone, "copy", ".git", "in2"))];
    for (const dryRun of [true, false]) {
      const r = await sweep([source()], { dryRun });
      expect([paths(r.removed), r.kept.map((k) => k.rule).sort()]).toEqual([[alone], ["contains", "contains", "main"]]);
    }
    expect(inner.map((p) => existsSync(p))).toEqual([true, true]);
  });

  test("a repo whose checkout moved: its live row's worktree, named by branch only, keeps the doomed one around it", async () => {
    const outer = worktree(repo(), "outer");
    const other = repo("other");
    const inner = worktree(other, "inner", join(outer, "inner"));
    renameSync(other, join(home, "moved"));
    const r = await sweep([source({ spinoffs: [liveRow("inner", { repo: "other", worktree: null })] }, {}, ["fixture", "other"])]);
    expect([r.removed, r.kept.map((k) => k.rule).sort(), existsSync(inner)]).toEqual([[], ["contains", "main"], true]);
  });

  test("a repo that stops listing after the folder was searched: that folder stays", async () => {
    const a = worktree(repo(), "a");
    const other = repo("other");
    let reads = 0;
    restores.push(
      __setSweepProcesses(async () => {
        if (++reads === 2) writeFileSync(join(other, ".git", "HEAD"), "broken");
        return [];
      }),
    );
    const r = await sweep([source({}, {}, ["fixture", "other"])]);
    expect([r.removed, paths(r.failed), existsSync(a)]).toEqual([[], [a], true]);
  });

  test("the builder of a live row on any server is not ended with the old worktree its agent row names", async () => {
    const main = repo();
    const old = worktree(main, "old");
    const ids = ["app-12", "app-13-b", "app-14", "app-15", "os-x", "idle"];
    const s = source({ agents: ids.map((id) => ({ id, worktree: old })), spinoffs: [liveRow("new")] });
    const team = source(
      {
        spinoffs: [
          liveRow("leg", { id: 2, ticket_ref: "APP-13", trial_leg: "b" }),
          liveRow("x", { id: 3, repo: "omnislash", branch: "refs/heads/os-x" }),
          // Handed off on a new branch: its builder is still named by the ref.
          liveRow("app-15-fix", { id: 4, repo: "omnislash", ticket_ref: "APP-15" }),
        ],
        agents: [{ id: "app-12", worktree: old }],
      },
      { label: "team", swept: false },
      [],
    );
    expect(paths((await sweep([s, team])).removed)).toEqual([old]);
    expect([s.done, team.done]).toEqual([["app-14", "idle"], []]);
  });

  test("with an origin whose HEAD is not set no branch is deleted; with no origin it is", async () => {
    const main = repo("fixture", "work");
    git(main, "remote", "add", "upstream", "/nowhere");
    worktree(main, "topic");
    expect((await sweep([source()])).removed.map((l) => l.branch_deleted)).toEqual([true]);
    git(main, "remote", "add", "origin", "/nowhere");
    for (const n of ["develop", "topic"]) worktree(main, n);
    const r = await sweep([source()]);
    expect(r.removed.map((l) => [l.branch_deleted, l.warnings])).toEqual([[false, []], [false, []]]);
    expect(branches(main)).toEqual(["develop", "topic", "work"]);
  });

  /** Run `script` around the sweep's own `git worktree remove`: `$real` is git, `$at` the worktree, `remove` the real call. */
  function aroundRemove(script: string): void {
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const real = `${Bun.which("git")} -c user.name=t -c user.email=t@example.com`;
    writeFileSync(join(bin, "git"), `#!/bin/sh\nreal="${real}"\nif [ "$3 $4" != "worktree remove" ]; then exec $real "$@"; fi\nmain=$2; at=$6\nremove() { $real -C "$main" worktree remove --force "$at"; }\nexec >/dev/null\n${script}\n`);
    chmodSync(join(bin, "git"), 0o755);
    const prev = process.env.PATH;
    process.env.PATH = `${bin}:${prev}`;
    restores.push(() => void (process.env.PATH = prev));
  }

  test("a commit made after the branch was read survives, with a warning", async () => {
    const main = repo();
    worktree(main, "a");
    aroundRemove(`$real -C "$at" commit -q --allow-empty -m late && remove`);
    const r = await sweep([source()]);
    expect([r.removed.map((l) => l.branch_deleted), branches(main), git(main, "log", "-1", "--format=%s", "a").trim()]).toEqual([[false], ["a", "main"], "late"]);
    expect(r.removed[0]!.warnings).toEqual([expect.stringContaining("branch a not deleted: ")]);
  });

  test("a branch checked out elsewhere since the remove survives", async () => {
    const main = repo();
    worktree(main, "a");
    const elsewhere = join(home, "elsewhere");
    aroundRemove(`remove && $real -C "$main" worktree add -q "${elsewhere}" a`);
    const r = await sweep([source()]);
    expect([r.removed.map((l) => [l.branch_deleted, l.warnings]), git(elsewhere, "log", "-1", "--format=%s").trim()]).toEqual([[[false, []]], "one"]);
  });

  test("a branch the main checkout, or a worktree whose folder is away, has in a rebase or bisect survives", async () => {
    const main = repo();
    git(main, "checkout", "-q", "-b", "low");
    git(main, "commit", "-q", "--allow-empty", "-m", "low");
    git(main, "checkout", "-q", "-b", "top");
    git(main, "commit", "-q", "--allow-empty", "-m", "top");
    // Stops at once, with low and top both still to be moved.
    expect(() => git(main, "-c", "sequence.editor=sed -i.bak 1ibreak", "rebase", "-q", "-i", "--update-refs", "--exec", "false", "--no-ff", "main")).not.toThrow();
    expect(git(main, "branch", "--show-current").trim()).toBe("");
    const away = worktree(main, "bisected", join(home, "away"));
    git(away, "bisect", "start");
    git(away, "checkout", "-q", "--detach");
    git(main, "worktree", "lock", away);
    renameSync(away, join(home, "unmounted"));
    for (const n of ["low", "top", "bisected"]) git(main, "worktree", "add", "-q", "--force", "--force", join(home, "wt", n), n);
    const r = await sweep([source()]);
    expect(new Map(r.removed.map((l) => [l.branch, [l.branch_deleted, l.warnings]]))).toEqual(new Map(["bisected", "low", "top"].map((b) => [b, [false, []]])));
    expect(branches(main)).toEqual(["bisected", "low", "main", "top"]);
  });

  test("a branch stays when a rebase record of its repo cannot be read", async () => {
    const main = repo();
    worktree(main, "a");
    const record = join(main, ".git", "rebase-merge");
    mkdirSync(record);
    chmodSync(record, 0o000);
    restores.push(() => chmodSync(record, 0o755));
    expect((await sweep([source()])).removed.map((l) => [l.branch_deleted, l.warnings])).toEqual([[false, []]]);
  });

  test("two doomed worktrees on one branch: the last one removed deletes it, with its config and not its neighbour's", async () => {
    const main = repo();
    worktree(main, "a");
    git(main, "worktree", "add", "-q", "--force", join(home, "wt", "a-again"), "a");
    git(main, "config", "branch.a.remote", "x");
    git(main, "config", "branch.main.remote", "x");
    const r = await sweep([source()]);
    expect([r.removed.map((l) => [l.branch_deleted, l.warnings]), branches(main)]).toEqual([[[false, []], [true, []]], ["main"]]);
    expect(git(main, "config", "--local", "--get-regexp", "^branch").trim()).toBe("branch.main.remote x");
  });

  test("a row's branch with refs/heads/ before it or spaces around it keeps its worktree, and so does a branch really called that", async () => {
    const main = repo();
    const a = worktree(main, "a");
    for (const branch of ["refs/heads/a", " a ", " refs/heads/a"]) {
      const r = await sweep([source({ spinoffs: [liveRow(branch, { worktree: null })] })]);
      expect([branch, r.removed, existsSync(a)]).toEqual([branch, [], true]);
    }
    git(main, "update-ref", "refs/heads/refs/heads/b", "HEAD");
    const b = join(home, "wt", "b");
    git(main, "worktree", "add", "-q", b, "refs/heads/refs/heads/b");
    git(b, "symbolic-ref", "HEAD", "refs/heads/refs/heads/b");
    expect(paths((await sweep([source({ spinoffs: [liveRow("refs/heads/b", { worktree: null })] })])).removed)).toEqual([a]);
  });

  test("an older closed PR does not end a row handed off again after a send-back", async () => {
    const a = worktree(repo(), "a");
    restores.push(__setSweepPrs(async () => [{ state: "CLOSED", headRefName: "a", isCrossRepository: false, closedAt: "2026-12-02T00:00:00Z" }]));
    const at = async (handed_off_at: string | null) => (await sweep([source({ spinoffs: [liveRow("a", { status: "ready-for-gate", handed_off_at })] })], { dryRun: true })).removed.length;
    expect([await at("2026-12-03T00:00:00Z"), await at(null), await at("2026-12-01T00:00:00Z")]).toEqual([0, 0, 1]);
    expect(existsSync(a)).toBe(true);
  });

  test("a live lease that names its worktree without a full path keeps it, and an expired one is released", async () => {
    const main = repo();
    const at = worktree(main, "b", join(home, "dev", "fixture.b"));
    const named = { fixture: main, alias: main };
    for (const key of ["fixture.b", "./fixture.b", "b", "alias.b", "fixture.b/apps", "./fixture.b/apps/cli/", "dev/fixture.b/apps", "b/apps"]) {
      const r = await sweep([source({ leases: [{ resource: `worktree:${key}`, holder: "x", expired: false }] }, { checkouts: async () => named })]);
      expect([key, r.removed, r.kept.map((k) => k.rule).sort()]).toEqual([key, [], ["lease", "main"]]);
    }
    // A launch adopts the branch's worktree wherever it already is.
    const adopted = [worktree(main, "c", join(home, "wt", "foo")), worktree(main, "feat/x", join(home, "wt", "bar"))];
    const leases = ["fixture.c", "fixture.feat/x", "fixture.b"].map((k) => ({ resource: `worktree:${k}`, holder: "x", expired: false }));
    expect((await sweep([source({ leases })])).removed).toEqual([]);
    for (const path of adopted) git(main, "worktree", "remove", path);
    const s = source({ leases: [{ resource: "worktree:fixture.b", holder: "x", expired: true }], agents: [{ id: "app-12", worktree: "fixture.b" }] });
    expect([paths((await sweep([s])).removed), s.released, s.done]).toEqual([[at], ["worktree:fixture.b"], ["app-12"]]);
  });

  test("a row that names its repo by a repo_checkouts key keeps its branch, though another repo has that name", async () => {
    const main = repo();
    const a = worktree(main, "a");
    const second = repo("other");
    const s = source({ spinoffs: [liveRow("a", { repo: "other", worktree: null })] }, { checkouts: async () => ({ other: main, second }) }, ["fixture", "second"]);
    expect([(await sweep([s])).removed, existsSync(a)]).toEqual([[], true]);
  });

  test("with --project, a worktree around another project's is kept, in a dry run too", async () => {
    const outer = worktree(repo(), "outer");
    const inner = worktree(repo("other"), "inner", join(outer, "inner"));
    const s = source({}, {}, ["fixture", "other"]);
    for (const dryRun of [true, false]) {
      const r = await sweep([s], { project: "fixture", dryRun });
      expect([r.removed, r.kept.map((k) => k.rule).sort(), existsSync(inner)]).toEqual([[], ["contains", "main"], true]);
    }
  });

  test("a worktree of a configured checkout no project has keeps the doomed one around it, and is not swept", async () => {
    const main = repo();
    const outer = worktree(main, "outer");
    const tools = repo("tools");
    const inner = worktree(tools, "inner", join(outer, "inner"));
    const own = worktree(tools, "own");
    const r = await sweep([source({}, { checkouts: async () => ({ fixture: main, tools }) })]);
    expect([r.removed, r.kept.map((k) => k.rule).sort(), r.projects.map((p) => p.project)]).toEqual([[], ["contains", "main"], ["fixture"]]);
    expect([existsSync(inner), existsSync(own)]).toEqual([true, true]);
  });

  test("an archived project is swept only when it is named", async () => {
    const a = worktree(repo(), "a");
    const s = source({}, { projects: async () => [{ id: "fixture", name: "fixture", git_remote: null, key: null, status: "archived" }] });
    expect([(await sweep([s])).removed, existsSync(a)]).toEqual([[], true]);
    expect(paths((await sweep([s], { project: "fixture" })).removed)).toEqual([a]);
  });

  test("a checkout git cannot list is a failed line, and the other projects are still swept", async () => {
    const a = worktree(repo(), "a");
    const broken = join(home, "dev", "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, ".git"), "gitdir: /nowhere\n");
    const s = source({}, {}, ["broken", "fixture"]);
    const r = await sweep([s]);
    expect([paths(r.removed), paths(r.failed)]).toEqual([[a], [broken]]);
    expect(renderWorktreeSweep(r)).toContain("total: 1 deleted, 1 kept, 1 failed");
    expect((await sweep([s], { project: "fixture" })).failed).toEqual([]);
    const both = await sweep([s, source({}, {}, ["broken"])]);
    expect([both.failed.length, renderWorktreeSweep(both).match(/FAILED/g)]).toEqual([1, ["FAILED"]]);
  });

  test("two servers with one project id on different checkouts: each is counted and printed on its own", async () => {
    const [one, two] = [repo("one"), repo("two")];
    const of = (path: string) => source({}, { checkouts: async () => ({ fixture: path }) });
    const r = await sweep([of(one), of(two)]);
    expect(r.projects.map((p) => [p.checkout, p.kept])).toEqual([[one, 1], [two, 1]]);
    expect(renderWorktreeSweep(r).match(/^ {2}kept/gm)).toHaveLength(2);
  });

  test("two projects on one checkout are swept once; --project leaves the other repos alone", async () => {
    const main = repo();
    const a = worktree(main, "a");
    const other = repo("other");
    const b = worktree(other, "b");
    const s = source({}, { checkouts: async () => ({ twin: main }) }, ["fixture", "twin", "other"]);
    const r = await sweep([s], { project: "twin" });
    expect([paths(r.removed), existsSync(b), r.projects.map((p) => p.project)]).toEqual([[a], true, ["fixture, twin"]]);
    await expect(sweep([s], { project: "nope" })).rejects.toThrow("no project 'nope'");
  });
});

describe("no answer means no delete", () => {
  const down = (what: string) => async () => {
    throw new Error(`${what} is down`);
  };

  test("failed rows, a failed T3 (its login, its list, a header), an unreadable process table: nothing goes", async () => {
    const a = worktree(repo(), "a");
    t3.threads.push(thread("t", a));
    await expect(sweep([source({}, { live: down("the store") })])).rejects.toThrow("could not read the live spinoff rows of the store: the store is down");
    await expect(sweep([source({}, { projects: down("the store") })])).rejects.toThrow("could not read the projects");
    await expect(sweep([source()], { t3: down("T3") })).rejects.toThrow("could not read T3: T3 is down");
    await expect(sweep([source()], { t3: async () => ({ ...t3.seam, list: down("the list") }) })).rejects.toThrow("could not read T3's threads: the list is down");
    await expect(sweep([source()], { t3: async () => ({ ...t3.seam, read: down("the header") }) })).rejects.toThrow("could not read T3's threads: the header is down");
    restores.push(__setSweepProcesses(async () => null));
    await expect(sweep([source()])).rejects.toThrow("could not read the process table");
    expect(existsSync(a)).toBe(true);
  });

  test("a malformed element in a live answer is a failed read", async () => {
    const a = worktree(repo(), "a");
    const bad: Array<Record<string, unknown>> = [
      { spinoffs: [liveRow("a", { branch: null, worktree: null })] },
      { spinoffs: [liveRow("a", { branch: " ", worktree: "" })] },
      { spinoffs: [{ ...liveRow("a"), status: undefined }] },
      { spinoffs: [{ ...liveRow("a"), branch: 7 }] },
      { spinoffs: [null] },
      { leases: [{ resource: "worktree:", holder: "x", expired: false }] },
      { leases: [{ resource: `worktree:${a}`, holder: "x" }] },
      { role_threads: [null] },
      { agents: [{ id: "app-12" }] },
      { agents: undefined },
    ];
    for (const now of bad) await expect(sweep([source(now as Partial<SpinoffLive>)])).rejects.toThrow("not a live-rows answer");
    expect(existsSync(a)).toBe(true);
  });

  test("a live row that names no branch and no folder is a failed read that names the row", async () => {
    const a = worktree(repo(), "a");
    for (const [branch, at] of [[null, "."], ["", "../"], [" ", " ./ "], ["refs/heads/", null], [null, "/"]] as const) {
      await expect(sweep([source({ spinoffs: [liveRow("a", { id: 7, branch, worktree: at })] })])).rejects.toThrow("spinoff #7 APP-12 names no branch and no worktree");
    }
    expect(existsSync(a)).toBe(true);
  });

  test("a role thread T3 deleted holds nothing and fails nothing", async () => {
    const a = worktree(repo(), "a");
    const read = async () => {
      throw new T3Error("refused", "gone", undefined, "thread_not_found");
    };
    expect(paths((await sweep([source({ role_threads: ["old"] })], { t3: async () => ({ ...t3.seam, read }) })).removed)).toEqual([a]);
  });

  test("two servers: either one's row keeps a worktree, an unswept one's too, and either one failing deletes nothing", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    const team = source({ spinoffs: [liveRow("a")] }, { label: "team", swept: false }, []);
    await expect(sweep([source(), source({}, { label: "team", swept: false, live: down("team") }, [])])).rejects.toThrow("rows of team: team is down");
    expect(existsSync(b)).toBe(true);
    expect(paths((await sweep([source(), team])).removed)).toEqual([b]);
    expect(existsSync(a)).toBe(true);
  });

  test("a row, a lease, a thread or a process that goes live between the plan and the delete keeps the worktree", async () => {
    const main = repo();
    for (const kind of ["row", "lease", "thread", "process"] as const) {
      const a = worktree(main, "a");
      const s = source();
      let reads = 0;
      const table: ProcessTable = [];
      const restore = __setSweepProcesses(async () => {
        // The plan's read of the facts ends here: what changes now is seen only by the read before the delete.
        if (++reads === 1) {
          if (kind === "row") s.now = { ...s.now, spinoffs: [liveRow("a")] };
          if (kind === "lease") s.now = { ...s.now, leases: [{ resource: `worktree:${a}`, holder: "x", expired: false }] };
          if (kind === "thread") t3.threads.push(thread("new", a, { status: "running", activeRunId: "r1" }));
          if (kind === "process") return (table.push({ pid: 7, paths: [a] }), []);
        }
        return table;
      });
      const r = await sweep([s]);
      restore();
      expect([kind, r.removed, r.kept.find((k) => k.path === a)?.rule]).toEqual([kind, [], kind]);
      t3.threads.length = 0;
      git(main, "worktree", "remove", "--force", a);
      git(main, "branch", "-D", "a");
    }
  });

  test("a row that goes live while T3 is being read before the delete keeps the worktree", async () => {
    const a = worktree(repo(), "a");
    const s = source();
    let planned = false;
    restores.push(__setSweepProcesses(async () => ((planned = true), [])));
    const list: typeof t3.seam.list = async (o) => {
      if (planned) s.now = { ...s.now, spinoffs: [liveRow("a")] };
      return t3.seam.list(o);
    };
    const r = await sweep([s], { t3: async () => ({ ...t3.seam, list }) });
    expect([r.removed, existsSync(a)]).toEqual([[], true]);
  });

  test("a settled subagent whose parent starts running after the plan keeps its worktree", async () => {
    const main = repo();
    const a = worktree(main, "a");
    t3.threads.push(thread("parent", main), thread("child", a, { parentThreadId: "parent", settled: true }));
    restores.push(__setSweepProcesses(async () => (Object.assign(t3.threads[0]!, { status: "running", activeRunId: "r1" }), [])));
    const r = await sweep([source()]);
    expect([r.removed, r.kept.find((k) => k.path === a)?.rule]).toEqual([[], "thread"]);
  });

  for (const kind of ["with a question waiting", "as an open role run's thread", "with a question waiting and reopened before the plan read its header"] as const) {
    test(`an old settled thread reopened and, after the plan, moved to a doomed worktree, idle, ${kind}, keeps it`, async () => {
      const main = repo();
      const a = worktree(main, "a");
      const s = source();
      t3.threads.push(thread("moved", main, { settled: true }));
      const updatedAt = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const list: typeof t3.seam.list = async (o) => {
        const page = await t3.seam.list(o);
        return { ...page, threads: page.threads.map((t) => ({ ...t, updatedAt })) };
      };
      // The plan reads a settled thread's header last: what changes now is seen only by the read before the delete.
      const read: typeof t3.seam.read = async (id, o) => {
        if (kind.endsWith("read its header")) t3.threads[0]!.settled = false;
        const planned = structuredClone(await t3.seam.read(id, o));
        const asks = kind.startsWith("with a question waiting");
        Object.assign(t3.threads[0]!, { settled: false, worktreePath: a, pendingRequestCount: asks ? 1 : 0 });
        if (!asks) s.now = { ...s.now, role_threads: ["moved"] };
        return planned;
      };
      const r = await sweep([s], { t3: async () => ({ ...t3.seam, list, read }) });
      expect([r.removed, r.kept.find((k) => k.path === a)?.rule, existsSync(a)]).toEqual([[], "thread", true]);
    });
  }

  test("a file that will not go is a failed line with git's message: the folder, branch, lease and agent are left, and the rest go", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    const stuck = join(a, "stuck");
    mkdirSync(stuck);
    writeFileSync(join(stuck, "file"), "x");
    chmodSync(stuck, 0o500);
    const s = source({ leases: [{ resource: `worktree:${a}`, holder: "app-12", expired: true }], agents: [{ id: "app-12", worktree: a }] });
    const r = await sweep([s]);
    chmodSync(stuck, 0o700);
    expect([paths(r.failed), paths(r.removed), branches(main), existsSync(join(stuck, "file"))]).toEqual([[a], [b], ["a", "main"], true]);
    expect(r.failed[0]!.error).toContain("failed to delete");
    expect([s.released, s.done]).toEqual([[], []]);
  });

  test("a folder that cannot be opened does not stop the rest", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    chmodSync(a, 0o000);
    const r = await sweep([source()]);
    chmodSync(a, 0o700);
    expect([r.failed, r.kept.find((k) => k.path === a)?.reason, paths(r.removed)]).toEqual([[], "its folder cannot be read", [b]]);
  });

  test("a read that fails part way stops the sweep: the rest are failed, not deleted", async () => {
    const main = repo();
    for (const n of ["a", "b", "c"]) worktree(main, n);
    const s = source();
    let reads = 0;
    // Two reads for the plan, two per delete.
    s.live = async () => {
      if (++reads > 4) throw new Error("the store went away");
      return s.now;
    };
    const r = await sweep([s]);
    expect([r.removed.length, r.failed.length]).toEqual([1, 2]);
    expect(r.failed.every((f) => f.error.startsWith("not deleted: could not read the live spinoff rows"))).toBe(true);
    expect(branches(main).length).toBe(3);
  });

  test("a worktree locked while the facts are read before its delete is kept", async () => {
    const main = repo();
    const [a, b] = [worktree(main, "a"), worktree(main, "b")];
    let reads = 0;
    restores.push(
      __setSweepProcesses(async () => {
        if (++reads === 2) git(main, "worktree", "lock", a);
        return [];
      }),
    );
    const r = await sweep([source()]);
    expect([r.kept.map((k) => k.rule).sort(), paths(r.removed), existsSync(a)]).toEqual([["locked", "main"], [b], true]);
  });
});
