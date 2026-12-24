// The demo spinoff kind: a ticket tagged `demo` runs a pinned copy of a repo, one per ticket, and only
// `ob spinoff demo-done` ends it. In-process against fresh SQLite databases and a fake T3. The git half runs for real
// in temp repos (a bare origin and a clone), so the pin, the worktree and the branch are what git says.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { parseLsof, parseSs } from "../../../apps/cli/src/ports.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import { addTags, createItem } from "../../../apps/cli/src/items.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { spinoffReady } from "../../../apps/cli/src/api/handlers.ts";
import { settleSweep } from "../../../apps/cli/src/t3/settle-sweep.ts";
import type { T3Thread } from "../../../apps/cli/src/t3/client.ts";
import { registerAgent } from "../src/agent.ts";
import { liveHold } from "../src/lease.ts";
import { __setSh, enqueueSpinoff, ensureWorktree, settleEndedBuilders, storeDemoPortsIo, type SpinoffRow } from "../src/commands/spinoff.ts";
import { demoEnvFor, prepareDemoCopies, releaseDemoLeases, renderDemoEnv, type DemoPortsIo } from "../src/spinoff-demo-copies.ts";
import { splitOwnRows } from "../../../apps/cli/src/t3/dispatch.ts";
import { flakeSlotKeyFor } from "../src/spinoff-flake.ts";
import { decideWorktree, type SweepWorktree } from "../src/worktree-sweep.ts";
import { demoBranchFor, demoEndError, demoPids, isDemoEnd, isDemoRow, isDemoTagged } from "../src/spinoff-demo.ts";

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

const DEMO_BODY = "Why: the owner shows the board.\n\n## Demo\n- bun run demo, then open the board\n";

// --- git, for real -------------------------------------------------------------------------------------

const GIT_ENV = (() => {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[key];
  return env;
})();

function run(cmd: string[], cwd?: string): { ok: boolean; out: string; err: string } {
  const p = Bun.spawnSync(cmd, { ...(cwd ? { cwd } : {}), env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString() };
}

function git(dir: string, ...args: string[]): string {
  const r = run(["git", "-C", dir, ...args]);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
  return r.out.trim();
}

/** The spinoff shell seam: git runs for real, anything else (gh, a notifier) reads as a quiet success. */
function realGit(): void {
  restores.push(__setSh((cmd, cwd) => (cmd[0] === "git" ? run(cmd, cwd) : { ok: true, err: "", out: "" })));
}

interface World {
  root: string;
  seed: string;
  repo: string;
  first: string;
}

/** A bare origin with one commit on main, a clone that pushes (`seed`) and the checkout ob dispatches into (`repo`). */
function gitWorld(): World {
  const root = mkdtempSync(join(tmpdir(), "ob-demo-git-"));
  restores.push(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  git(seed, "checkout", "-q", "-b", "main");
  const first = pushCommit(seed, "first");
  const repo = join(root, "acme");
  git(root, "clone", "-q", origin, repo);
  return { root, seed, repo, first };
}

function pushCommit(seed: string, name: string): string {
  writeFileSync(join(seed, `${name}.txt`), `${name}\n`);
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", name);
  git(seed, "push", "-q", "origin", "main");
  return git(seed, "rev-parse", "HEAD");
}

// --- the store -----------------------------------------------------------------------------------------

async function ticket(dbPath: string, opts: { tags?: string[]; body?: string; project?: string | null } = {}): Promise<string> {
  const db = openDb(dbPath, { create: true });
  try {
    const project = opts.project === undefined ? "acme" : opts.project;
    if (project) await registerTestProject(db, { name: project, kind: "side" }).catch(() => undefined);
    const id = await createItem(db, { type: "task", title: "Show the board", body: opts.body ?? DEMO_BODY, projectId: project });
    if (opts.tags && opts.tags.length > 0) await addTags(db, id, opts.tags);
    return id;
  } finally {
    db.close();
  }
}

async function rows(dbPath: string): Promise<SpinoffRow[]> {
  return JSON.parse((await runCli(dbPath, ["spinoff", "list", "--json"])).out) as SpinoffRow[];
}

/** The stored status (the list prints "building" for launched). */
function storedStatus(dbPath: string, id: number): string {
  const db = openDb(dbPath);
  try {
    return (db.query("SELECT status FROM spinoff WHERE id = ?").get(id) as { status: string }).status;
  } finally {
    db.close();
  }
}

const demoRows = async (dbPath: string) => (await rows(dbPath)).filter(isDemoRow);

async function itemStatus(dbPath: string, id: string): Promise<string> {
  const db = openDb(dbPath);
  try {
    return (db.query("SELECT status FROM item WHERE id = ?").get(id) as { status: string }).status;
  } finally {
    db.close();
  }
}

/** A fake T3 that stays up for the whole test, so the launched thread is still there for reconcile and close. */
function t3For(repo: string): FakeT3Install {
  const t3 = installFakeT3([repo]);
  restores.push(() => t3.restore());
  return t3;
}

/** `ob spinoff <id>` into `repo`, its worktree at `wt` (not created first: the dispatch makes it). */
function dispatchDemo(dbPath: string, id: string, repo: string, wt: string, ...extra: string[]) {
  return runCli(dbPath, ["spinoff", id, "--repo", repo, "--worktree", wt, "--brief", "b", ...extra]);
}

/** A launched demo row, seeded by hand, its worktree `wt` (left as given: a path may be absent on purpose). */
async function seedDemoRow(dbPath: string, id: string, wt: string): Promise<SpinoffRow> {
  const db = openDb(dbPath, { create: true });
  try {
    const { row } = await enqueueSpinoff(db, { ticketRef: id, repo: "/r/acme", branch: "ignored", mode: "interactive", brief: "b", worktree: wt, baseSha: "a".repeat(40) });
    db.query("UPDATE spinoff SET status = 'launched', agent_id = ?, launcher = 't3', t3_thread_id = 'demo-thread-1', item_id = ? WHERE id = ?").run(row.branch, id, row.id);
    await registerAgent(db, { id: row.branch, ticket: id, branch: row.branch, worktree: wt, status: "working", ttlS: 900 });
    return { ...row, status: "launched", agent_id: row.branch, launcher: "t3", t3_thread_id: "demo-thread-1", item_id: id } as SpinoffRow;
  } finally {
    db.close();
  }
}

function freshWt(world: World, name = "acme.demo"): string {
  return join(world.root, name);
}

// --- the pure rules ------------------------------------------------------------------------------------

describe("the demo rules", () => {
  test("the tag is matched exactly: demo-kind is not a demo", () => {
    expect(isDemoTagged(["demo"])).toBe(true);
    expect(isDemoTagged(["Demo "])).toBe(true);
    expect(isDemoTagged(["demo-kind"])).toBe(false);
    expect(isDemoTagged([])).toBe(false);
  });

  test("a demo row is known by its demo/ branch, and its end by the demo: marker on a failed row", () => {
    expect(demoBranchFor("APP-12")).toBe("demo/app-12");
    expect(isDemoRow({ branch: "demo/app-12" })).toBe(true);
    expect(isDemoRow({ branch: "app-12" })).toBe(false);
    expect(demoEndError("")).toBe("demo: done");
    expect(demoEndError("shown")).toBe("demo: shown");
    expect(isDemoEnd({ status: "failed", error: "demo: shown" })).toBe(true);
    expect(isDemoEnd({ status: "failed", error: "spike: answered" })).toBe(false);
    expect(isDemoEnd({ status: "launched", error: null })).toBe(false);
  });

  test("demoPids takes a cwd or binary inside the worktree, never one next door, never its own", () => {
    const table = [
      { pid: 10, paths: ["/w/acme.demo"] },
      { pid: 11, paths: ["/usr/bin/bun", "/w/acme.demo/apps/web"] },
      { pid: 12, paths: ["/w/acme.demo-other"] },
      { pid: 13, paths: ["/w/acme.demo"] },
    ];
    expect(demoPids(table, "/w/acme.demo", [13])).toEqual([10, 11]);
  });
});

// --- dispatch ------------------------------------------------------------------------------------------

describe("ob spinoff on a demo ticket", () => {
  test("pins the worktree at origin/main, takes no repo slot another builder holds, and launches", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    const t3 = t3For(w.repo);
    // Another builder holds the acme slot.
    const other = await ticket(dbPath, { body: "## Drilled\n- read\n\n## Done when\n- a test" });
    const otherWt = mkdtempSync(join(w.root, "other-"));
    expect((await runCli(dbPath, ["spinoff", other, "--repo", w.repo, "--branch", `build-${other}`, "--worktree", otherWt, "--brief", "b", "--no-check", "test"])).code).toBe(0);
    const db = openDb(dbPath);
    const holder = (await liveHold(db, "repo:acme"))?.holder;
    db.close();
    expect(holder).toBeTruthy();

    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    const r = await dispatchDemo(dbPath, id, w.repo, wt);
    expect(r.err).not.toContain("held by");
    expect(r.code).toBe(0);
    expect(t3.launches).toHaveLength(2);
    const [row] = await demoRows(dbPath);
    expect(storedStatus(dbPath, row!.id)).toBe("launched");
    expect(row!.branch.startsWith("demo/")).toBe(true);
    expect(row!.base_sha).toBe(w.first);
    expect(git(wt, "rev-parse", "HEAD")).toBe(w.first);
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe(row!.branch);
    const after = openDb(dbPath);
    expect((await liveHold(after, "repo:acme"))?.holder).toBe(holder);
    const demoHolds = after.query("SELECT resource FROM lease WHERE holder = ? OR holder = ?").all(row!.branch, row!.agent_id ?? "") as Array<{ resource: string }>;
    expect(demoHolds.map((l) => l.resource).filter((x) => x.startsWith("repo:"))).toEqual([]);
    after.close();
  });

  test("--sha pins an older commit; a new commit on main moves neither the worktree nor the row, reconcile included", async () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    const r = await dispatchDemo(dbPath, id, w.repo, wt, "--sha", w.first.slice(0, 10));
    expect(r.code).toBe(0);
    expect(git(wt, "rev-parse", "HEAD")).toBe(w.first);
    expect((await demoRows(dbPath))[0]!.base_sha).toBe(w.first);

    pushCommit(w.seed, "third");
    git(w.repo, "fetch", "-q", "origin");
    expect(git(w.repo, "rev-parse", "origin/main")).not.toBe(second);
    expect((await runCli(dbPath, ["spinoff", "reconcile"])).code).toBe(0);
    expect(git(wt, "rev-parse", "HEAD")).toBe(w.first);
    expect(storedStatus(dbPath, (await demoRows(dbPath))[0]!.id)).toBe("launched");
  });

  test("a second dispatch exits 1 naming the row, its worktree and its thread, and queues nothing", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    expect((await dispatchDemo(dbPath, id, w.repo, wt)).code).toBe(0);
    const [row] = await demoRows(dbPath);

    const again = await dispatchDemo(dbPath, id, w.repo, freshWt(w, "acme.demo-2"));
    expect(again.code).toBe(1);
    expect(again.err).toContain("already has a live demo");
    expect(again.err).toContain(`spinoff #${row!.id}`);
    expect(again.err).toContain(wt);
    expect(again.err).toContain(row!.t3_thread_id!);
    expect(await rows(dbPath)).toHaveLength(1);
  });

  test("an old worktree at another commit is refused by path; nothing is queued", async () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    git(w.repo, "fetch", "-q", "origin");
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    git(w.repo, "worktree", "add", "-q", "--detach", wt, second);
    const r = await dispatchDemo(dbPath, id, w.repo, wt, "--sha", w.first);
    expect(r.code).toBe(1);
    expect(r.err).toContain(wt);
    expect(r.err).toContain("Nothing was queued");
    expect(await rows(dbPath)).toHaveLength(0);
  });

  test("a leftover demo branch at another commit is refused, naming the branch delete; nothing is queued", async () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    git(w.repo, "fetch", "-q", "origin");
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const probe = await dispatchDemo(dbPath, id, w.repo, freshWt(w, "probe"), "--sha", w.first);
    expect(probe.code).toBe(0);
    const [row] = await demoRows(dbPath);
    // the probe only names the branch: end it, then leave its branch behind at another commit
    expect((await runCli(dbPath, ["spinoff", "demo-done", row!.ticket_ref])).code).toBe(0);
    git(w.repo, "branch", "-f", row!.branch, second);
    const r = await dispatchDemo(dbPath, id, w.repo, freshWt(w), "--sha", w.first);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`branch -D ${row!.branch}`);
    expect(r.err).toContain("Nothing was queued");
    expect((await demoRows(dbPath)).filter((x) => x.status !== "failed")).toHaveLength(0);
  });

  test("a demo queued with spinoff queue launches on a later dispatch, at its queued pin", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    const q = await runCli(dbPath, ["spinoff", "queue", id, "--repo", w.repo, "--worktree", wt, "--brief", "b"]);
    expect(q.err).toBe("");
    expect(q.code).toBe(0);
    pushCommit(w.seed, "second");
    const r = await dispatchDemo(dbPath, id, w.repo, wt);
    expect(r.err).not.toContain("live demo");
    expect(r.code).toBe(0);
    const demos = await demoRows(dbPath);
    expect(demos).toHaveLength(1);
    expect(demos[0]!.status).not.toBe("pending");
    expect(git(wt, "rev-parse", "HEAD")).toBe(w.first);
  });

  test("a demo/ branch on a ticket that is not a demo exits 2", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { body: "## Drilled\n- read\n\n## Done when\n- a test" });
    const r = await runCli(dbPath, ["spinoff", id, "--repo", w.repo, "--worktree", freshWt(w), "--brief", "b", "--no-check", "test", "--branch", "demo/x"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("is for a ticket tagged demo");
    expect(await rows(dbPath)).toHaveLength(0);
  });

  test("a demo at priority flake takes no flake slot", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const db = openDb(dbPath);
    try {
      db.query("UPDATE item SET priority = 5 WHERE id = ?").run(id); // PRIORITY_FLAKE
    } finally {
      db.close();
    }
    expect((await dispatchDemo(dbPath, id, w.repo, freshWt(w))).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const db2 = openDb(dbPath);
    try {
      expect(await flakeSlotKeyFor(db2, row!)).toBeNull();
    } finally {
      db2.close();
    }
  });

  test("the launch adopts a demo worktree only at its pinned commit", () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    git(w.repo, "fetch", "-q", "origin");
    const wt = freshWt(w);
    git(w.repo, "worktree", "add", "-q", "--detach", wt, second);
    const row = { id: 1, ticket_ref: "APP-12", repo: w.repo, branch: "demo/app-12", worktree: wt, base_sha: w.first } as unknown as SpinoffRow;
    expect(() => ensureWorktree(row)).toThrow("not the pinned");
    expect(ensureWorktree({ ...row, base_sha: second })).toBe(wt);
  });

  test("--sha on a ticket that is not a demo exits 2", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { body: "## Drilled\n- read\n\n## Done when\n- a test" });
    const r = await runCli(dbPath, ["spinoff", id, "--repo", w.repo, "--worktree", freshWt(w), "--brief", "b", "--no-check", "test", "--sha", w.first]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--sha pins a demo");
    expect(await rows(dbPath)).toHaveLength(0);
  });

  test("an unknown --sha exits 1 before any row", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const r = await dispatchDemo(dbPath, id, w.repo, freshWt(w), "--sha", "deadbeefdeadbeef");
    expect(r.code).toBe(1);
    expect(r.err).toContain("no commit deadbeefdeadbeef");
    expect(await rows(dbPath)).toHaveLength(0);
  });

  test("a demo ticket with no ## Demo section is refused, and nothing is queued", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"], body: "Why: show it." });
    const r = await dispatchDemo(dbPath, id, w.repo, freshWt(w));
    expect(r.code).toBe(1);
    expect(r.err).toContain("## Demo");
    expect(r.err).toContain("Nothing was queued");
    expect(await rows(dbPath)).toHaveLength(0);
  });
});

// --- the lifecycle leaves a live demo alone ------------------------------------------------------------

describe("a live demo is left alone", () => {
  test("settleEndedBuilders: an ended thread does not retire a demo row", async () => {
    const row = { id: 1, ticket_ref: "APP-12", branch: "demo/app-12", status: "launched", launcher: "t3", t3_thread_id: "th", verdict: null, worktree: "/w/a" } as unknown as SpinoffRow;
    const build = { ...row, id: 2, ticket_ref: "APP-13", branch: "app-13" } as SpinoffRow;
    const stamps: Array<{ id: number }> = [];
    const out = await settleEndedBuilders(
      [row, build],
      { ended: async () => "is settled", committed: async () => false, isSpike: async () => false },
      async (input) => {
        stamps.push(input as { id: number });
        return null;
      },
      async () => ({ done: true, error: null }) as never,
    );
    // The ordinary build beside it is retired, so the pass did run.
    expect(out.retired.map((x) => x.ticket)).toEqual(["APP-13"]);
    expect(stamps.map((s) => s.id)).toEqual([2]);
  });

  test("reconcile: a demo whose ticket is done and whose thread is gone stays launched", async () => {
    realGit();
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = mkdtempSync(join(tmpdir(), "ob-demo-wt-"));
    restores.push(() => rmSync(wt, { recursive: true, force: true }));
    const row = await seedDemoRow(dbPath, id, wt);
    const db = openDb(dbPath);
    db.query("UPDATE item SET status = 'done' WHERE id = ?").run(id);
    db.close();
    t3For("/r/acme"); // no thread at all: the builder reads as gone
    expect((await runCli(dbPath, ["spinoff", "reconcile"])).code).toBe(0);
    expect(storedStatus(dbPath, row.id)).toBe("launched");
  });

  test("the settle sweep keeps the demo's thread", async () => {
    const t3 = t3For("/r/acme");
    const old = new Date(Date.now() - 6 * 3600_000).toISOString();
    const thread: T3Thread = {
      threadId: "demo-thread-1",
      projectId: "proj-0",
      title: "demo",
      status: "idle",
      worktreePath: null,
      branch: null,
      settled: false,
      archived: false,
      model: "claude-opus-5-5",
      providerInstanceId: "claudeAgent",
      activeRunId: null,
      latestRunId: null,
      pendingRequestCount: 0,
      updatedAt: old,
    };
    t3.threads.push(thread);
    const report = await settleSweep({
      seam: t3.seam,
      rows: {
        spinoffs: [{ id: 1, ticket_ref: "APP-12", branch: "demo/app-12", worktree: "/w/acme.demo", agent_id: "demo/app-12", t3_thread_id: "demo-thread-1", status: "launched" }],
        agents: [],
        leases: [],
        roleThreads: [],
      },
    });
    expect(report.rows.find((x) => x.threadId === "demo-thread-1")?.action).toBe("kept");
    expect(t3.threads[0]!.settled).toBe(false);
  });

  test("ob spinoff sweep keeps the worktree of a live demo row", () => {
    const wt: SweepWorktree = { path: "/w/acme.demo", listed: "/w/acme.demo", branch: "demo/app-12", isMain: false, midway: null, locked: null, symlink: false, missing: false, repo: "/r" };
    const d = decideWorktree(wt, {
      cwd: "/r",
      checkouts: ["/r"],
      rows: [{ id: 1, ticket_ref: "APP-12", status: "launched", repo: "/r", branch: "demo/app-12", places: ["/w/acme.demo"], trial_leg: null, handed_off_at: null, pr: "unreadable" }],
      threads: [],
      leases: [],
      processes: [],
    });
    expect(d.keep).toBe("row");
  });

  test("ob spinoff cleanup keeps a live demo's worktree, though its branch is merged into main", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    expect((await dispatchDemo(dbPath, id, w.repo, wt)).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const r = await runCli(dbPath, ["spinoff", "cleanup", "--repo", w.repo, "--json"]);
    expect(r.code).toBe(0);
    expect(existsSync(wt)).toBe(true);
    expect(git(w.repo, "rev-parse", "--verify", `refs/heads/${row!.branch}`)).toBe(w.first);
    expect(JSON.stringify(JSON.parse(r.out).removed ?? [])).not.toContain(row!.branch);
  });
});

// --- handoff and close refuse ----------------------------------------------------------------------------

describe("a demo has no handoff and no plain close", () => {
  test("ob spinoff handoff exits 1 with the demo-done hint", async () => {
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    const row = await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-absent-wt"));
    const r = await runCli(dbPath, ["spinoff", "handoff", row.ticket_ref]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`a demo has no handoff; end it with ob spinoff demo-done ${row.ticket_ref}`);
    expect(storedStatus(dbPath, row.id)).toBe("launched");
  });

  test("the API handoff refuses the same way", async () => {
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    const row = await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-absent-wt"));
    const db = openDb(dbPath);
    try {
      const err = (await spinoffReady(asStore(db), { id: row.id }).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain(`a demo has no handoff; end it with ob spinoff demo-done ${row.ticket_ref}`);
    } finally {
      db.close();
    }
    expect(storedStatus(dbPath, row.id)).toBe("launched");
  });

  test("ob spinoff abandon exits 1 with the demo-done hint; the row stays live", async () => {
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    const row = await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-abandon", "acme.demo"));
    const r = await runCli(dbPath, ["spinoff", "abandon", row.ticket_ref, "--force", "--note", "x"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`ob spinoff demo-done ${row.ticket_ref}`);
    expect(storedStatus(dbPath, row.id)).toBe("launched");
  });

  test("a close run from the demo's own thread counts that row as its own, wherever its cwd is", () => {
    const rows = [{ worktree: "/w/acme.demo-app-12", status: "failed", error: "demo: done", t3_thread_id: "t-own" }];
    expect(splitOwnRows(rows, "/w/acme", "t-own").own).toHaveLength(1);
    expect(splitOwnRows(rows, "/w/acme", "t-other").others).toHaveLength(1);
  });

  test("ob close exits 1 and names ob spinoff demo-done; the ticket stays open", async () => {
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-absent-wt"));
    const r = await runCli(dbPath, ["close", id]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("ob spinoff demo-done");
    expect(await itemStatus(dbPath, id)).not.toBe("done");
  });
});

// --- demo-done -------------------------------------------------------------------------------------------

describe("ob spinoff demo-done", () => {
  test("a worktree that is not on this machine exits 1 and names the path", async () => {
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo"] });
    const absent = join(tmpdir(), "ob-demo-elsewhere", "acme.demo");
    const row = await seedDemoRow(dbPath, id, absent);
    const r = await runCli(dbPath, ["spinoff", "demo-done", row.ticket_ref]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(absent);
    expect(r.err).toContain("not on this machine");
    expect(storedStatus(dbPath, row.id)).toBe("launched");
  });

  test.each([false, true])("a queued demo ends without a worktree (spike tag %s)", async (spike) => {
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: spike ? ["demo", "spike"] : ["demo"] });
    const row = await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-never", "acme.demo"));
    const db = openDb(dbPath);
    try {
      db.query("UPDATE spinoff SET status = 'pending', t3_thread_id = NULL WHERE id = ?").run(row.id);
    } finally {
      db.close();
    }
    const r = await runCli(dbPath, ["spinoff", "demo-done", row.ticket_ref]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(storedStatus(dbPath, row.id)).toBe("failed");
    expect(await itemStatus(dbPath, id)).toBe("done");
  });

  test("API demo-done closes a dual-tagged demo and propagates a mirror failure", async () => {
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, { tags: ["demo", "spike"] });
    const row = await seedDemoRow(dbPath, id, join(tmpdir(), "ob-demo-never", "acme.demo"));
    const db = openDb(dbPath);
    try {
      db.query("UPDATE spinoff SET status = 'pending', t3_thread_id = NULL WHERE id = ?").run(row.id);
      const token = "synthetic-demo-token";
      const api = createObApi({ store: async () => asStore(db), token: () => ({ token, path: "/unused", reason: null, message: null }) });
      const result = await runCli(dbPath, ["spinoff", "demo-done", row.ticket_ref], {
        api: { base: "https://demo.example.test", token, transport: async (req) => {
          const res = await api(new Request(req.url, req));
          let body = await res.text();
          if (req.url.endsWith("/close")) body = JSON.stringify({ ...JSON.parse(body), issue_error: "mirror unavailable" });
          return { status: res.status, body };
        } },
      });
      expect(await itemStatus(dbPath, id)).toBe("done");
      expect(result.err).toContain("mirror unavailable");
      expect(result.code).toBe(1);
    } finally {
      db.close();
    }
  });

  test("a run stopped after the stamp is finished by the next run: worktree removed, ticket closed", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    expect((await dispatchDemo(dbPath, id, w.repo, wt)).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const db = openDb(dbPath);
    try {
      db.query("UPDATE spinoff SET status = 'failed', error = 'demo: done' WHERE id = ?").run(row!.id);
    } finally {
      db.close();
    }
    const r = await runCli(dbPath, ["spinoff", "demo-done", row!.ticket_ref]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("already done");
    expect(existsSync(wt)).toBe(false);
    expect(await itemStatus(dbPath, id)).toBe("done");
  });

  test("--json prints one document with the close folded in", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    expect((await dispatchDemo(dbPath, id, w.repo, freshWt(w))).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const r = await runCli(dbPath, ["spinoff", "demo-done", row!.ticket_ref, "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { lines: string[]; close: unknown };
    expect(Array.isArray(doc.lines)).toBe(true);
    expect(doc.close).not.toBeNull();
  });

  test("stops a real process in the worktree, removes the worktree and branch, stamps the row, closes the ticket; a second run is a no-op", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    expect((await dispatchDemo(dbPath, id, w.repo, wt)).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const server = Bun.spawn(["sleep", "300"], { cwd: wt, stdout: "ignore", stderr: "ignore" });
    restores.push(() => server.kill("SIGKILL"));

    const r = await runCli(dbPath, ["spinoff", "demo-done", row!.ticket_ref, "--note", "shown to the owner"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`pid ${server.pid}: stopped (SIGTERM)`);
    await server.exited;
    expect(server.signalCode).toBe("SIGTERM");
    expect(existsSync(wt)).toBe(false);
    expect(run(["git", "-C", w.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${row!.branch}`]).ok).toBe(false);
    const ended = (await rows(dbPath)).find((x) => x.id === row!.id)!;
    expect(ended.status).toBe("failed");
    expect(ended.error).toBe("demo: shown to the owner");
    expect(await itemStatus(dbPath, id)).toBe("done");

    const again = await runCli(dbPath, ["spinoff", "demo-done", row!.ticket_ref]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("was already ended; nothing left to do");
    expect(again.out).toContain("already removed");
    expect(again.out).toContain("already deleted");
    expect(again.out).toContain("is closed");
  });
});

// --- the before copy and its ports ---------------------------------------------------------------------

/** A fake \`ss\` line for each listening port. */
const ssOf = (ports: number[]) => ports.map((p) => `LISTEN 0 4096 0.0.0.0:${p} 0.0.0.0:* users:(("node",pid=1,fd=3))`).join("\n");

function storeIo(dbPath: string, listening: number[] = []) {
  const db = openDb(dbPath, { create: true });
  restores.push(() => db.close());
  return { ...storeDemoPortsIo(asStore(db)), listeners: () => ({ tool: "ss" as const, list: parseSs(ssOf(listening)) }), lanIp: () => ({ tool: "ip" as const, ip: null }), firewallTool: "ufw" as const, ufw: () => null, tailscaleIp: () => "100.64.0.9" };
}

function plainRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ob-demo-copy-"));
  restores.push(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  return dir;
}

const shGit = (cmd: string[], cwd?: string) => run(cmd, cwd);

describe("a demo's before copy", () => {
  test("--before makes a second worktree at the before commit, with leased ports, env files and one exclude line; show prints both", async () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    const dbPath = freshDbPath();
    const t3 = t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    const r = await dispatchDemo(dbPath, id, w.repo, wt, "--before", w.first);
    expect(r.err).not.toContain("error");
    expect(r.code).toBe(0);
    expect(t3.launches).toHaveLength(1);
    const [row] = await demoRows(dbPath);
    expect(row!.base_sha).toBe(second);
    expect(row!.demo_before_sha).toBe(w.first);
    expect(git(wt, "rev-parse", "HEAD")).toBe(second);
    expect(git(`${wt}-before`, "rev-parse", "HEAD")).toBe(w.first);
    expect(git(`${wt}-before`, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`${row!.branch}-before`);
    const afterEnv = readFileSync(join(wt, ".ob-demo.env"), "utf8").split("\n");
    const beforeEnv = readFileSync(join(`${wt}-before`, ".ob-demo.env"), "utf8").split("\n");
    expect(afterEnv[0]).toBe("OB_DEMO_SIDE=after");
    expect(beforeEnv[0]).toBe("OB_DEMO_SIDE=before");
    const db = openDb(dbPath);
    const leases = db.query("SELECT resource, holder FROM lease WHERE holder LIKE 'demo:%' ORDER BY holder").all() as Array<{ resource: string; holder: string }>;
    db.close();
    expect(leases.map((l) => l.holder.split(":").at(-1))).toEqual(["after", "before"]);
    expect(afterEnv).toContain(`PORT=${leases[0]!.resource.slice(5)}`);
    const exclude = readFileSync(join(w.repo, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((l) => l === ".ob-demo.env")).toHaveLength(1);
    expect(git(wt, "status", "--porcelain")).toBe("");

    const show = await runCli(dbPath, ["spinoff", "show", id]);
    expect(show.out).toContain(`demo after:  PORT=${leases[0]!.resource.slice(5)}`);
    expect(show.out).toContain(`demo before:  PORT=${leases[1]!.resource.slice(5)}`);
  });

  test("--before on a ticket that is not a demo exits 2", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { body: "## Drilled\n- read\n\n## Done when\n- a test" });
    const r = await runCli(dbPath, ["spinoff", id, "--repo", w.repo, "--worktree", freshWt(w), "--brief", "b", "--no-check", "test", "--before", w.first]);
    expect(r.code).toBe(2);
    expect(await rows(dbPath)).toEqual([]);
  });

  test("an unknown before commit exits 1 and a before equal to the after exits 2; nothing is queued", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    expect((await dispatchDemo(dbPath, id, w.repo, freshWt(w), "--before", "f".repeat(40))).code).toBe(1);
    expect((await dispatchDemo(dbPath, id, w.repo, freshWt(w), "--before", w.first)).code).toBe(2);
    expect(await rows(dbPath)).toEqual([]);
  });

  test("spinoff queue stores the before commit; a later dispatch with another --before exits 1 naming both", async () => {
    realGit();
    const w = gitWorld();
    const second = pushCommit(w.seed, "second");
    pushCommit(w.seed, "third");
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    const q = await runCli(dbPath, ["spinoff", "queue", id, "--repo", w.repo, "--worktree", wt, "--brief", "b", "--before", w.first]);
    expect(q.code).toBe(0);
    expect((await demoRows(dbPath))[0]!.demo_before_sha).toBe(w.first);
    const r = await dispatchDemo(dbPath, id, w.repo, wt, "--before", second);
    expect(r.code).toBe(1);
    expect(r.err).toContain(w.first.slice(0, 12));
    expect(r.err).toContain(second.slice(0, 12));
  });

  test("a path longer than maxPathBytes is refused before any row", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    expect((await runCli(dbPath, ["config", "set", "demo_env_by_repo", JSON.stringify({ acme: { ports: ["PORT"], maxPathBytes: 10 } })])).code).toBe(0);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const r = await dispatchDemo(dbPath, id, w.repo, freshWt(w));
    expect(r.code).toBe(1);
    expect(await rows(dbPath)).toEqual([]);
  });

  test("spinoff queue refuses a long path too, and the store takes only a full before sha", async () => {
    realGit();
    const w = gitWorld();
    const dbPath = freshDbPath();
    t3For(w.repo);
    expect((await runCli(dbPath, ["config", "set", "demo_env_by_repo", JSON.stringify({ acme: { maxPathBytes: 10 } })])).code).toBe(0);
    const id = await ticket(dbPath, { tags: ["demo"] });
    expect((await runCli(dbPath, ["spinoff", "queue", id, "--repo", w.repo, "--worktree", freshWt(w), "--brief", "b"])).code).toBe(1);
    expect(await rows(dbPath)).toEqual([]);
    const db = openDb(dbPath);
    restores.push(() => db.close());
    await expect(enqueueSpinoff(db, { ticketRef: id, repo: "/r/acme", branch: "x", mode: "interactive", brief: "b", worktree: "/r/x", baseSha: "a".repeat(40), demoBeforeSha: "main" })).rejects.toThrow(/full commit sha/);
  });

  test("config set refuses a bad demo_env_by_repo shape with a usage error", async () => {
    const dbPath = freshDbPath();
    for (const bad of ["[]", '{"acme":{"ports":["port"]}}', '{"acme":{"env":{"X":"{NOPE}"}}}', '{"acme":{"ports":["PORT"],"env":{"PORT":"x"}}}']) {
      expect((await runCli(dbPath, ["config", "set", "demo_env_by_repo", bad])).code).toBe(2);
    }
  });

  test("templates fill {host} and port names; values are single-quoted", () => {
    const spec = demoEnvFor(JSON.stringify({ acme: { ports: ["PORT", "API_PORT"], env: { API_URL: "http://{host}:{API_PORT}", Q: "it's" } } }), "/x/acme");
    const text = renderDemoEnv("after", spec, { PORT: 5100, API_PORT: 5101 }, "100.64.0.9");
    expect(text.split("\n")[0]).toBe("OB_DEMO_SIDE=after");
    expect(text).toContain("API_URL='http://100.64.0.9:5101'");
    expect(text).toContain("Q='it'\\''s'");
  });
});

describe("a demo's ports", () => {
  const row = (wt: string) => ({ ticket_ref: "APP-12", worktree: wt, demo_before_sha: "b".repeat(40) });

  test("a launch refuses a path longer than maxPathBytes before it takes a port", async () => {
    const io = storeIo(freshDbPath());
    await expect(prepareDemoCopies(row("/r/a-long-demo-path"), { ports: ["PORT"], env: {}, maxPathBytes: 8 }, io, shGit)).rejects.toThrow();
    expect(await io.leases()).toEqual([]);
  });

  test("a re-launch keeps the held ports and claims only a newly named one", async () => {
    const after = plainRepo();
    mkdirSync(`${after}-before`);
    restores.push(() => rmSync(`${after}-before`, { recursive: true, force: true }));
    const io = storeIo(freshDbPath());
    const first = await prepareDemoCopies(row(after), { ports: ["PORT"], env: {}, maxPathBytes: null }, io, shGit);
    const again = await prepareDemoCopies(row(after), { ports: ["PORT", "API_PORT"], env: {}, maxPathBytes: null }, io, shGit);
    expect(again[0]!.ports.PORT).toBe(first[0]!.ports.PORT);
    expect(again[1]!.ports.PORT).toBe(first[1]!.ports.PORT);
    const all = [...Object.values(again[0]!.ports), ...Object.values(again[1]!.ports)];
    expect(new Set(all).size).toBe(4);
    expect((await io.leases()).filter((l) => (l.holder ?? "").startsWith("demo:"))).toHaveLength(4);
  });

  test("too few free ports exits 1, gives back what this run took and names the holders", async () => {
    const after = plainRepo();
    mkdirSync(`${after}-before`);
    restores.push(() => rmSync(`${after}-before`, { recursive: true, force: true }));
    const busy = Array.from({ length: 99 }, (_, i) => 5100 + i); // one free port: the after copy takes it, the before copy finds none
    const io = storeIo(freshDbPath(), busy);
    await expect(prepareDemoCopies(row(after), { ports: ["PORT"], env: {}, maxPathBytes: null }, io, shGit)).rejects.toThrow(/too few free ports.*Held now/s);
    expect((await io.leases()).filter((l) => (l.holder ?? "").startsWith("demo:"))).toEqual([]);
    expect(existsSync(join(after, ".ob-demo.env"))).toBe(false);
  });

  test("a darwin-shaped io: the host comes from ipconfig and the claim skips an lsof listener", async () => {
    const after = plainRepo();
    const db = openDb(freshDbPath(), { create: true });
    restores.push(() => db.close());
    const lsof = "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 9 me 20u IPv4 0xa 0t0 TCP *:5100 (LISTEN)\nnode 9 me 21u IPv6 0xb 0t0 TCP [::]:5101 (LISTEN)\n";
    const io = {
      ...storeDemoPortsIo(asStore(db)),
      listeners: () => ({ tool: "lsof" as const, list: parseLsof(lsof) }),
      lanIp: () => ({ tool: "ipconfig" as const, ip: "10.20.28.246" }),
      firewallTool: null,
      ufw: () => null,
      tailscaleIp: () => null,
    };
    const [copy] = await prepareDemoCopies({ ticket_ref: "APP-12", worktree: after }, { ports: ["PORT"], env: {}, maxPathBytes: null }, io, shGit);
    expect(copy!.host).toBe("10.20.28.246");
    expect(copy!.ports.PORT).toBe(5102);
  });

  test("the API release lists the leases and gives back each port of each holder through the release half", async () => {
    const released: string[] = [];
    const leases = [
      { resource: "port:5100", holder: "demo:app-12:after" },
      { resource: "port:5101", holder: "demo:app-12:before" },
      { resource: "port:5102", holder: "someone-else" },
    ] as unknown as Awaited<ReturnType<DemoPortsIo["leases"]>>;
    const io = { leases: async () => leases, release: async (resource: string, holder: string) => void released.push(`${resource} ${holder}`) };
    const out = await releaseDemoLeases(io, ["demo:app-12:after", "demo:app-12:before"]);
    expect(released).toEqual(["port:5100 demo:app-12:after", "port:5101 demo:app-12:before"]);
    expect(out).toHaveLength(2);
  });

  test("demo-done stops the before copy too, removes both worktrees and branches, releases both holders; a second run is a no-op", async () => {
    realGit();
    const w = gitWorld();
    pushCommit(w.seed, "second");
    const dbPath = freshDbPath();
    t3For(w.repo);
    const id = await ticket(dbPath, { tags: ["demo"] });
    const wt = freshWt(w);
    expect((await dispatchDemo(dbPath, id, w.repo, wt, "--before", w.first)).code).toBe(0);
    const [row] = await demoRows(dbPath);
    const before = Bun.spawn(["sleep", "300"], { cwd: `${wt}-before`, stdout: "ignore", stderr: "ignore" });
    restores.push(() => before.kill("SIGKILL"));
    const r = await runCli(dbPath, ["spinoff", "demo-done", id]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`pid ${before.pid}: stopped (SIGTERM)`);
    await before.exited;
    expect(existsSync(wt)).toBe(false);
    expect(existsSync(`${wt}-before`)).toBe(false);
    expect(run(["git", "-C", w.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${row!.branch}-before`]).ok).toBe(false);
    expect(r.out).toContain("ports: released");
    const db = openDb(dbPath);
    expect(db.query("SELECT COUNT(*) AS n FROM lease WHERE holder LIKE 'demo:%'").get()).toEqual({ n: 0 });
    db.close();
    const again = await runCli(dbPath, ["spinoff", "demo-done", id]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("nothing left to do");
    expect(again.out).toContain("ports: already released");
  });
});
