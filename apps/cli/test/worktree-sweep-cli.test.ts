// `ob spinoff sweep` end to end, against the local store and over the API. HOME is a temp folder in every test, so the
// only checkouts the command can find are the fixture repos made here.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAgent, registerAgent } from "../../../platform/cli-coord/src/agent.ts";
import { getSpinoffRow, markSpinoffReady, markSpinoffSentBack } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { acquireLease, listLeasesByHolder } from "../../../platform/cli-coord/src/lease.ts";
import { spinoffLive } from "../../../platform/cli-coord/src/spinoff-live.ts";
import { __setSweepProcesses, __setSweepPrs } from "../../../platform/cli-coord/src/worktree-sweep.ts";
import type { ApiTransport } from "../src/api/client.ts";
import { OB_API_PREFIX } from "../src/api/contract.ts";
import { sha256Hex } from "../src/api/scoped-tokens.ts";
import { createObApi } from "../src/api/server.ts";
import { setConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { eq } from "../src/db/orm.ts";
import { asStore, type Store } from "../src/db/store.ts";
import { createItem } from "../src/items.ts";
import { installFakeT3, type FakeT3Install } from "./fake-t3.ts";
import { freshDbPath, runCli } from "./helpers.ts";
import { ErrorAnswer, twoServers } from "./support/two-servers.ts";
import { registerTestProject } from "./helpers.ts";

const PROJECT = "sweep-fixture";
const NONE = { spinoffs: [], leases: [], role_threads: [], agents: [] };
let home: string;
let main: string;
let dbPath: string;
let t3: FakeT3Install;
let restores: Array<() => void>;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "worktree-sweep-cli-")));
  const prev = process.env.HOME;
  process.env.HOME = home;
  main = join(home, "dev", PROJECT);
  t3 = installFakeT3([main]);
  restores = [() => void (process.env.HOME = prev), t3.restore, __setSweepProcesses(async () => []), __setSweepPrs(async () => null)];
  mkdirSync(main, { recursive: true });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  dbPath = freshDbPath();
  await withStore((s) => registerTestProject(s, { name: PROJECT, kind: "side" }));
});
afterEach(() => {
  for (const r of restores.reverse()) r();
  rmSync(home, { recursive: true, force: true });
});

function git(...args: string[]): void {
  const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[key];
  const p = Bun.spawnSync(["git", "-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { env });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
}

const at = (name: string) => join(home, "wt", name);
const addWorktree = (name: string) => git("worktree", "add", "-q", "-b", name, at(name));

async function withStore<T>(fn: (s: Store) => Promise<T>): Promise<T> {
  const db = openDb(dbPath);
  try {
    return await fn(asStore(db));
  } finally {
    db.close();
  }
}

/** A worktree and a stored row for each status; only the first four are live. An abandoned row is stored as failed. */
const STATUSES = ["pending", "launching", "launched", "ready-for-gate", "merged", "failed"];
async function everyStatus(): Promise<void> {
  for (const s of STATUSES) addWorktree(s);
  await withStore(async (s) => {
    for (const [i, status] of STATUSES.entries()) {
      await s.q.insert(s.t.spinoff).values({ ticket_ref: `APP-${i + 1}`, repo: PROJECT, branch: status, worktree: at(status), mode: "interactive", brief: "b", status, request_at: "2026-12-01T00:00:00Z" });
    }
  });
}

/** The real API over the test's database. */
function host(token = "admin-token-that-is-long-enough-000"): { api: { base: string; token: string; transport: ApiTransport }; close(): void } {
  const db = openDb(dbPath);
  const scoped = "scoped-token-that-is-long-enough-000";
  const serve = createObApi({
    store: async () => asStore(db),
    token: () => ({ token: "admin-token-that-is-long-enough-000", path: "/nowhere", reason: null, message: null }),
    scopedTokens: () => ({ entries: [{ user: "alice", sha256: sha256Hex(scoped), projects: [PROJECT], families: ["spinoffs", "projects"] }], path: "/nowhere", message: null }),
  });
  const transport: ApiTransport = async (req) => {
    const res = await serve(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body ? { body: req.body } : {}) }));
    return { status: res.status, body: await res.text() };
  };
  return { api: { base: "http://api-host.local", token: token === "scoped" ? scoped : token, transport }, close: () => db.close() };
}

for (const over of ["the local store", "the API"] as const) {
  test(`over ${over}: live rows keep their worktrees, landed and failed ones go`, async () => {
    await everyStatus();
    addWorktree("no-row");
    const h = over === "the API" ? host() : null;
    const deps = h ? { api: h.api, cwd: home } : {};
    const dry = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT, "--dry-run"], deps);
    expect([dry.code, dry.err]).toEqual([0, ""]);
    expect(dry.out).toContain("total: 3 would delete, 5 kept, 0 failed (dry run, nothing changed)");
    expect(existsSync(at("no-row"))).toBe(true);

    const r = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT, "--json"], deps);
    h?.close();
    const report = JSON.parse(r.out) as Record<"removed" | "kept" | "failed", Array<{ branch: string }>>;
    expect([r.code, report.removed.map((l) => l.branch).sort(), report.failed]).toEqual([0, ["failed", "merged", "no-row"], []]);
    expect(report.kept.map((l) => l.branch).sort()).toEqual(["launched", "launching", "main", "pending", "ready-for-gate"]);
    expect([...STATUSES, "no-row"].filter((n) => existsSync(at(n)))).toEqual(["pending", "launching", "launched", "ready-for-gate"]);
  });
}

for (const over of ["the local store", "the API"] as const) {
  test(`over ${over}: a broken repo_checkouts deletes nothing and exits 1`, async () => {
    addWorktree("a");
    for (const bad of ["{not json", "[]", '{"app":1}']) {
      await withStore((s) => setConfig(s, "repo_checkouts", bad));
      const h = over === "the API" ? host() : null;
      const r = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT], h ? { api: h.api, cwd: home } : {});
      h?.close();
      expect([r.code, existsSync(at("a"))]).toEqual([1, true]);
      expect(r.err).toContain("the repo_checkouts setting is not a JSON object of paths");
    }
  });
}

for (const over of ["the local store", "the API"] as const) {
  test(`over ${over}: the agent of a deleted worktree goes, and a live lease it holds on another one stays`, async () => {
    for (const n of ["old", "leased"]) addWorktree(n);
    await withStore(async (s) => {
      await registerAgent(s, { id: "worker", worktree: at("old"), ttlS: 900 });
      await acquireLease(s, `worktree:${at("leased")}`, "worker", 900);
    });
    const h = over === "the API" ? host() : null;
    // The second sweep would delete what the first one unleased.
    for (let i = 0; i < 2; i++) expect((await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT], h ? { api: h.api, cwd: home } : {})).code).toBe(0);
    h?.close();
    expect([existsSync(at("old")), existsSync(at("leased"))]).toEqual([false, true]);
    expect(await withStore(async (s) => [await getAgent(s, "worker"), await listLeasesByHolder(s, "worker")])).toEqual([null, [`worktree:${at("leased")}`]]);
  });
}

test("a handed-off row's handoff time is its newest handoff, and is unknown when the trail has none", async () => {
  await withStore(async (s) => {
    const item_id = await createItem(s, { type: "task", title: "one" });
    const values = { repo: PROJECT, mode: "interactive", brief: "b", request_at: "2026-12-01T00:00:00Z", launched_at: "2026-12-01T00:00:00Z" };
    await s.q.insert(s.t.spinoff).values([
      { ...values, ticket_ref: "APP-12", branch: "a", worktree: at("a"), status: "launched", item_id },
      { ...values, ticket_ref: "APP-13", branch: "b", worktree: at("b"), status: "ready-for-gate" },
    ]);
    const now = async () => Object.fromEntries((await spinoffLive(s)).spinoffs.map((r) => [r.branch, r.handed_off_at]));
    const rowA = async () => (await getSpinoffRow(s, 1))!;
    const ev = s.t.event;
    await markSpinoffReady(s, await rowA());
    await s.q.update(ev).set({ ts: "2026-12-01T01:00:00Z" }).where(eq(ev.item_id, item_id));
    expect(await now()).toEqual({ a: "2026-12-01T01:00:00Z", b: null });
    await markSpinoffSentBack(s, await rowA());
    expect(await now()).toEqual({ a: null, b: null });
    await markSpinoffReady(s, await rowA());
    expect((await now()).a! > "2026-12-01T01:00:00Z").toBe(true);
  });
});

test("a failed T3 read deletes nothing and exits 1", async () => {
  addWorktree("a");
  t3.seam.list = async () => {
    throw new Error("T3 is down");
  };
  const r = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT]);
  expect([r.code, existsSync(at("a"))]).toEqual([1, true]);
  expect(r.err).toContain("could not read T3's threads: T3 is down");
});

test("remote_host and a project-scoped token are refused by name, with nothing deleted", async () => {
  addWorktree("a");
  const scoped = host("scoped");
  const r = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT], { api: scoped.api, cwd: home });
  scoped.close();
  expect([r.code, existsSync(at("a"))]).toEqual([1, true]);
  expect(r.err).toContain("a project-scoped token cannot run spinoff sweep");

  await withStore((s) => setConfig(s, "remote_host", "ob@server"));
  const prev = process.env.OB_REMOTE;
  for (const local of [false, true]) {
    if (local) process.env.OB_REMOTE = "0";
    const refused = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT]);
    if (prev === undefined) delete process.env.OB_REMOTE;
    else process.env.OB_REMOTE = prev;
    expect([refused.code, existsSync(at("a"))]).toEqual([1, true]);
    expect(refused.err).toContain("remote_host");
  }
});

test("an old host, or an answer that is not a live-rows answer, deletes nothing", async () => {
  addWorktree("a");
  const answers: Array<[number, unknown, string]> = [
    [404, { error: { code: "unknown_endpoint", message: "no such route" } }, "too old for spinoff sweep"],
    [400, { error: { code: "bad_request", message: "'live' is not a row id" } }, "too old for spinoff sweep"],
    [200, { spinoffs: [], leases: [], agents: [] }, "not a live-rows answer"],
    [500, { error: { code: "internal", message: "broken" } }, "could not read the live spinoff rows of the API host"],
  ];
  for (const [status, body, says] of answers) {
    const transport: ApiTransport = async (req) =>
      req.url.includes(`${OB_API_PREFIX}/spinoffs/live`)
        ? { status, body: JSON.stringify(body) }
        : { status: 200, body: JSON.stringify({ projects: [{ id: PROJECT, name: PROJECT, key: null, git_remote: null }], config: { repo_checkouts: {} } }) };
    const r = await runCli(dbPath, ["spinoff", "sweep", "--project", PROJECT], { api: { base: "http://api-host.local", token: "t", transport }, cwd: home });
    expect([status, r.code, existsSync(at("a"))]).toEqual([status, 1, true]);
    expect(r.err).toContain(says);
  }
});

test("two servers: the rows of both are read whatever --server says, and one failing deletes nothing", async () => {
  addWorktree("a");
  addWorktree("b");
  const s = twoServers();
  try {
    s.configure();
    s.home.projects.push({ id: PROJECT, name: PROJECT, key: null });
    s.home.routes.set("GET /spinoffs/live", () => NONE);
    s.home.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: {} } }));
    s.team.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: {} } }));
    s.team.routes.set("GET /spinoffs/live", () => new ErrorAnswer(500, "internal", "team is broken"));
    const failed = await runCli(dbPath, ["spinoff", "sweep", "--server", "home"], { cwd: home });
    expect([failed.code, existsSync(at("a")), existsSync(at("b"))]).toEqual([1, true, true]);
    expect(failed.err).toContain("team is broken");

    s.team.routes.set("GET /spinoffs/live", () => ({ ...NONE, spinoffs: [{ id: 3, ticket_ref: "APP-12", status: "launched", repo: PROJECT, branch: "a", worktree: at("a"), trial_leg: null, handed_off_at: null }] }));
    const other = await runCli(dbPath, ["spinoff", "sweep", "--server", "team"], { cwd: home });
    expect([other.code, existsSync(at("b"))]).toEqual([0, true]);
    const r = await runCli(dbPath, ["spinoff", "sweep"], { cwd: home });
    expect([r.code, existsSync(at("a")), existsSync(at("b"))]).toEqual([0, true, false]);
    expect(r.out.match(/^total:/gm)).toHaveLength(1);
  } finally {
    s.close();
  }
});

test("OMNISLASH_API beside a servers file is refused: the other server's rows would go unread", async () => {
  addWorktree("a");
  const s = twoServers();
  const prev = process.env.OMNISLASH_API;
  try {
    s.configure();
    s.home.projects.push({ id: PROJECT, name: PROJECT, key: null });
    s.home.routes.set("GET /spinoffs/live", () => NONE);
    s.home.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: {} } }));
    process.env.OMNISLASH_API = s.home.url;
    process.env.OMNISLASH_API_TOKEN = "t";
    const r = await runCli(dbPath, ["spinoff", "sweep"], { cwd: home });
    expect([r.code, existsSync(at("a"))]).toEqual([1, true]);
    expect(r.err).toContain("unset it and run again");
  } finally {
    if (prev === undefined) delete process.env.OMNISLASH_API;
    else process.env.OMNISLASH_API = prev;
    s.close();
  }
});
