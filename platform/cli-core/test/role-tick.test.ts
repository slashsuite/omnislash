// OS-67: `ob role tick` writes what needs a team's architect into its inbox (one row per finding, keyed so an unchanged
// finding writes nothing) and delivers it with `deliverToRole`. No unread rows after the writes is one line and no T3
// call. The good-night lock keeps the rows and starts and sends nothing.
//
// The CLI cases run locally against a throwaway SQLite store through `runCli`; the stale-builder case runs again over
// the API on a real Postgres store (the harness role-deliver.test.ts uses). T3 is the fake seam. The findings reader is
// also tested on its own with a fixed clock.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, type CliResult, addProject } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { __setT3Seam, storeAgentRegistry, worktreeRepoOf, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import type { RoleMessage } from "../../../apps/cli/src/inbox.ts";
import type { RoleRun } from "../../../apps/cli/src/role-run.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { getConfig, setConfig } from "../../../apps/cli/src/config.ts";
import { addTeam, moveProject } from "../../../apps/cli/src/team.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi } from "./scoped-api-harness.ts";
import { architectActivity, updateArchitectPolicy } from "../../../apps/cli/src/architect-activity.ts";
import { CallTimeoutError } from "../../../apps/cli/src/deadline.ts";
import { addLink, createItem, getItem } from "../../../apps/cli/src/items.ts";
import { PRIORITY_CRITICAL, PRIORITY_FLAKE, PRIORITY_HIGH, PRIORITY_MEDIUM } from "../../../apps/cli/src/priority.ts";
import { closeItem, setTodayRank } from "../../../apps/cli/src/workflow.ts";
import { dispatchUsage, NO_USAGE_LINE } from "../../../apps/cli/src/usage-gate.ts";
import { roleTickFindings } from "../../../apps/cli/src/api/handlers.ts";
import { builderContextFindings, recordStaleBuilder, tickClientKey, tickFindings } from "../../../apps/cli/src/role-tick.ts";
import { Database } from "bun:sqlite";
import { nightLockedUntil } from "../../../apps/cli/src/role-deliver.ts";
import { endNight, startNight } from "../../../apps/cli/src/night.ts";
import { recordSpinoffCheck } from "../../cli-coord/src/spinoff-check.ts";
import { eq } from "drizzle-orm";
import { t3BaseUrl } from "../../../apps/cli/src/t3/client.ts";

/** The checkout a role run opens in: this repo, which the fake T3 lists as a project. */
const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const MIN = 60_000;

let fake: FakeT3Install | null = null;
let home: string;
let prevHome: string | undefined;

beforeEach(() => {
  // The night lock is read from $HOME at call time: every case gets an empty home, so the desktop's own lock never leaks in.
  prevHome = process.env.HOME;
  home = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "ob-tick-home-"));
  process.env.HOME = home;
});

afterEach(() => {
  fake?.restore();
  fake = null;
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

function t3(): FakeT3Install {
  fake = installFakeT3([REPO]);
  return fake;
}

/** A seam that records every call and answers none, for the cases that must not touch T3. */
function countingSeam(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const seam = new Proxy({} as T3Seam, {
    get: (_t, prop) => async () => {
      calls.push(String(prop));
      throw new Error(`unexpected T3 call: ${String(prop)}`);
    },
  });
  return { calls, restore: __setT3Seam(seam) };
}

function lock(content: string): void {
  mkdirSync(join(home, ".cache"), { recursive: true });
  writeFileSync(join(home, ".cache", "ob-good-night"), content);
}

interface Harness {
  run(args: string[]): Promise<CliResult>;
  store: Store;
}

/** Team `t` with project `tickp`, whose checkout is this repo. */
async function setup(h: Harness): Promise<void> {
  expect((await addProject(h.run, "tickp", "--kind", "side", "--team", "t")).code).toBe(0);
  await setConfig(h.store, "repo_checkouts", JSON.stringify({ tickp: REPO }));
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = { run: (args) => runCli(dbPath, args), store: sqliteStoreFor(db) };
  await setup(h);
  return h;
}

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

async function withApi(fn: (h: Harness) => Promise<void>, olderServer = false, releases?: ApiTransport): Promise<void> {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const obApi = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
  });
  const transport: ApiTransport = async (req) => {
    if (releases && req.url.endsWith("/tick/dependency-releases")) return releases(req);
    if (olderServer && req.url.endsWith("/tick/stale-builder")) {
      return { status: 404, body: JSON.stringify({ error: { code: "unknown_endpoint", message: "update the API", served: [] } }) };
    }
    const res = await obApi(
      new Request(req.url.replace(BASE, "http://api-host.local"), {
        method: req.method,
        headers: req.headers,
        ...(req.body === undefined ? {} : { body: req.body }),
      }),
    );
    return { status: res.status, body: await res.text() };
  };
  const deps = { api: { base: BASE, token: TOKEN, transport } };
  const h: Harness = { run: (args) => runCli(freshDbPath(), args, deps), store };
  try {
    await setup(h);
    await fn(h);
  } finally {
    await store.close?.();
    await lease.release();
  }
}

async function messages(store: Store): Promise<RoleMessage[]> {
  const t = store.t.roleMessage;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleMessage[];
}

async function runs(store: Store): Promise<RoleRun[]> {
  const t = store.t.roleRun;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleRun[];
}

/** A `building` spinoff row in `repo` whose builder last beat `heartbeatAt`. */
async function building(store: Store, ref: string, heartbeatAt: string, repo = "tickp", launcher: string | null = "t3"): Promise<void> {
  const id = ref.toLowerCase();
  await store.q.insert(store.t.agent).values({ id, ticket: ref, worktree: `/wt/${id}`, branch: id, status: "working", started_at: heartbeatAt, heartbeat_at: heartbeatAt, ttl_s: 3600 });
  await store.q.insert(store.t.spinoff).values({
    ticket_ref: ref,
    repo,
    branch: id,
    worktree: `/wt/${id}`,
    mode: "interactive",
    brief: "b",
    status: "launched",
    launcher,
    agent_id: id,
    request_at: heartbeatAt,
    launched_at: heartbeatAt,
  });
}

const ago = (mins: number, now = new Date()): string => new Date(now.getTime() - mins * MIN).toISOString();

const ALL_TWO = { problem: 2, scope: 2, done: 2, design: 2, proof: 2, unknowns: 2, size: 2 };
const SIDE = { does: "Does it.", files: ["apps/cli/src/x.ts"], questions: [], scores: ALL_TWO };
const READY_BODY = "Need.\n\n## Drilled\n- read the code\n\n## Done when\n- a test shows it";

/** An item that would dispatch today: Drilled, Done when, and a `go` check on this body. */
async function dispatchReady(store: Store, projectId: string, title: string, priority: number | null = null): Promise<string> {
  const id = await createItem(store, { type: "task", title, body: READY_BODY, projectId, priority });
  await recordSpinoffCheck(store, id, { architect: SIDE, checker: SIDE });
  return id;
}


/** A live thread `seat-1` in the fake T3, named by the role's agent row the way an old binding left it. */
async function bindSeat(store: Store, f: FakeT3Install, role = "architect", threadId = "seat-1"): Promise<void> {
  f.threads.push({
    threadId,
    projectId: "proj-0",
    title: `t · ${role}`,
    status: "idle",
    worktreePath: null,
    branch: null,
    settled: false,
    archived: false,
    model: "claude-opus-5-5",
    providerInstanceId: "claudeAgent",
    activeRunId: null,
    latestRunId: null,
  });
  await storeAgentRegistry(store).register({ id: `${role}-t`, worktree: REPO, status: "planning", launcher: "t3", sessionId: threadId, ttlS: 3600 });
}

const staleBuilder = async (h: Harness) => {
  const f = t3();
  const heartbeat = ago(61);
  await building(h.store, "TP-1", heartbeat);
  const first = await h.run(["role", "tick"]);
  expect(first.err).toBe("");
  expect(first.code).toBe(0);
  expect(first.out).toContain("role tick t: wrote #1 stale-builder TP-1");
  expect(first.out).toContain("role tick t architect: run 1 opened, thread t3-1, with 1 message in its start brief");
  // OS-57: the run delivery just opened is not end-checked in the same pass.
  expect(first.out).toContain("role tick t architect: kept (messages were just delivered to it)");
  const rows = await messages(h.store);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ from_actor: "tick", ref: "TP-1", client_key: `tick:t:stale-builder:TP-1:building@${heartbeat}`, read_by: "role-run-1" });
  expect((await architectActivity(h.store, "t")).revision).toBe(0);
  expect(f.launches).toHaveLength(1);
  expect(f.launches[0]!.message).toContain("TP-1 is building but its builder tp-1 has given no heartbeat");

  const second = await h.run(["role", "tick"]);
  expect(second.code).toBe(0);
  // OS-57: the end pass reads the open run (no context db under this HOME) and keeps it, mid-turn.
  expect(second.out.trim().split("\n")).toEqual([
    "role tick t: nothing new",
    "role tick t architect: context unknown for t3-1",
    "role tick t architect: kept (it has a run in flight (running))",
  ]);
  expect(await messages(h.store)).toHaveLength(1);
  expect(f.launches).toHaveLength(1);
  expect(f.sends).toHaveLength(0);
  expect((await runs(h.store)).map((r) => r.id)).toEqual([1]);
};

async function linkedBuilder(store: Store, repo: string) {
  const id = await createItem(store, { type: "task", title: "Quiet task", projectId: repo });
  const ref = (await getItem(store, id))!.ref ?? id;
  const heartbeat = ago(61);
  await building(store, ref, heartbeat, repo);
  await store.q.update(store.t.spinoff).set({ item_id: id }).where(eq(store.t.spinoff.ticket_ref, ref));
  return { id, ref, stamp: `building@${heartbeat}` };
}

async function linkedStaleBuilder(h: Harness, held = false) {
  const f = t3();
  const { id, ref, stamp } = await linkedBuilder(h.store, "tickp");
  if (held) await updateArchitectPolicy(h.store, "t", { restartLocked: true });
  const until = new Date(Date.now() + 60 * MIN).toISOString();
  lock(`${until}\n`);
  const first = await h.run(["role", "tick"]);
  expect(first.err).toBe("");
  expect(first.out).toContain(`role tick t: wrote #1 stale-builder ${ref}`);
  expect(first.out).toContain("1 unread kept, nothing started or sent");
  expect(f.launches).toHaveLength(0);
  if (held) {
    expect((await architectActivity(h.store, "t")).revision).toBe(0);
    expect(await messages(h.store)).toMatchObject([{ architect_intent: null, project_id: null, item_id: null }]);
    await updateArchitectPolicy(h.store, "t", { restartLocked: false });
    const retry = await h.run(["role", "tick"]);
    expect(retry.code).toBe(0);
    expect(retry.out).not.toContain("wrote");
    expect(retry.out).toContain("1 unread kept, nothing started or sent");
    expect(f.launches).toHaveLength(0);
  }
  expect((await architectActivity(h.store, "t")).revision).toBe(1);
  expect(await messages(h.store)).toMatchObject([{
    client_key: `tick:t:stale-builder:${ref}:${stamp}`, read_at: null, architect_intent: "work", project_id: "tickp", item_id: id,
  }]);
  rmSync(join(home, ".cache", "ob-good-night"));
  const next = await h.run(["role", "tick"]);
  expect(next.out).not.toContain("wrote");
  expect(next.out).toContain("with 1 message in its start brief");
  expect(f.launches).toHaveLength(1);
  expect(f.sends).toHaveLength(0);
  expect((await messages(h.store)).map(m => m.read_by)).toEqual(["role-run-1"]);
  expect((await architectActivity(h.store, "t")).revision).toBe(1);
}

test("linked stale alert survives the night and delivers once locally", async () => linkedStaleBuilder(await local()));
test("linked stale alert survives the night and delivers once over the API", () => withApi(linkedStaleBuilder), 60_000);

test("a held alert counts without a second write locally", async () => linkedStaleBuilder(await local(), true));
test("a held alert counts without a second write over the API", () => withApi(h => linkedStaleBuilder(h, true)), 60_000);

describe("ob role tick, locally", () => {
  test("no unread rows and no findings: one line, exit 0, zero seam calls, no row", async () => {
    const h = await local();
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.err).toBe("");
    expect(res.code).toBe(0);
    expect(res.out.trim()).toBe("role tick t: nothing new");
    expect(seam.calls).toEqual([]);
    expect(await messages(h.store)).toEqual([]);
    expect(await runs(h.store)).toEqual([]);
  });

  test("a builder with a 61 minute old heartbeat: one tick row and one run; a second tick writes and starts nothing", async () => {
    await staleBuilder(await local());
  });

  test("a flake item with no live spinoff row: one row, keyed on its updated_at", async () => {
    const h = await local();
    const f = t3();
    const id = await createItem(h.store, { type: "task", title: "a flaky test", projectId: "tickp", priority: PRIORITY_FLAKE });
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    const rows = await messages(h.store);
    expect(rows).toHaveLength(1);
    const [item] = (await h.store.q.select().from(h.store.t.item)) as Array<{ id: string; updated_at: string }>;
    expect(rows[0]!.client_key).toBe(`tick:t:flake:${id}:${item!.updated_at}`);
    expect(rows[0]!.body).toContain("is a flake ticket in tickp");
    expect(f.launches).toHaveLength(1);
  });

  test("OS-134: a paused project's flake item writes nothing", async () => {
    const h = await local();
    await createItem(h.store, { type: "task", title: "a flaky test", projectId: "tickp", priority: PRIORITY_FLAKE });
    expect((await h.run(["project", "pause", "tickp"])).code).toBe(0);
    expect(await tickFindings(h.store, "t")).toEqual([]);
  });

  test("an idle project whose top item is dispatch-ready: one row, keyed on the item's ref and updated_at", async () => {
    const h = await local();
    t3();
    const id = await dispatchReady(h.store, "tickp", "ready work");
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    const rows = await messages(h.store);
    expect(rows).toHaveLength(1);
    const [item] = (await h.store.q.select().from(h.store.t.item)) as Array<{ updated_at: string }>;
    expect(rows[0]!.client_key).toBe(`tick:t:idle-repo:tickp:${id}@${item!.updated_at}`);
    expect(rows[0]!.ref).toBe("tickp");
  });

  test("idle projects: a blocked top item or one with no go check gives nothing; a dispatch-ready one gives a finding", async () => {
    const h = await local();
    t3();
    for (const p of ["tickq", "tickr"]) expect((await addProject(h.run, p, "--kind", "side", "--team", "t")).code).toBe(0);
    // tickp: its only item is blocked. tickq: Drilled and Done when, but no check. tickr: dispatch-ready.
    const blocked = await dispatchReady(h.store, "tickp", "blocked work");
    expect((await h.run(["block", blocked, "--reason", "waiting"])).code).toBe(0);
    await createItem(h.store, { type: "task", title: "unchecked work", body: READY_BODY, projectId: "tickq" });
    const ready = await dispatchReady(h.store, "tickr", "ready work");
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    const rows = await messages(h.store);
    expect(rows.map((m) => m.ref)).toEqual(["tickr"]);
    expect(rows[0]!.client_key).toStartWith(`tick:t:idle-repo:tickr:${ready}@`);
  });

  test("a lock file that is empty or not a timestamp is unlocked: the tick delivers", async () => {
    for (const content of ["", "not a time\n"]) {
      const h = await local();
      const f = t3();
      lock(content);
      expect(nightLockedUntil()).toBeNull();
      await building(h.store, "TP-1", ago(61));
      const res = await h.run(["role", "tick"]);
      expect(res.code).toBe(0);
      expect(res.out).toContain("run 1 opened");
      expect(f.launches).toHaveLength(1);
      f.restore();
      fake = null;
    }
  });

  test("under a future night lock the tick writes the row but starts nothing and sends nothing", async () => {
    const h = await local();
    const until = new Date(Date.now() + 6 * 60 * MIN).toISOString();
    lock(`${until}\n`);
    await building(h.store, "TP-1", ago(61));
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.code).toBe(0);
    expect(res.out).toContain("role tick t: wrote #1 stale-builder TP-1");
    expect(res.out).toContain(`role tick t: good night until ${until}; 1 unread kept, nothing started or sent`);
    expect(seam.calls).toEqual([]);
    expect(await messages(h.store)).toMatchObject([{ ref: "TP-1", read_at: null }]);
    expect(await runs(h.store)).toEqual([]);
  });

  test("a shared lock with no file on this machine holds the tick the same way", async () => {
    const h = await local();
    const until = new Date(Date.now() + 6 * 60 * MIN).toISOString();
    await startNight(h.store, { until, host: "laptop" });
    await building(h.store, "TP-1", ago(61));
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.code).toBe(0);
    expect(res.out).toContain(`role tick t: good night until ${until}; 1 unread kept, nothing started or sent`);
    expect(seam.calls).toEqual([]);
    expect(await runs(h.store)).toEqual([]);
  });

  test("a shared lock ended early wins over a stale future file: the tick delivers", async () => {
    const h = await local();
    const f = t3();
    const until = new Date(Date.now() + 6 * 60 * MIN).toISOString();
    lock(`${until}\n`);
    await startNight(h.store, { until, host: "laptop" });
    await endNight(h.store, { why: "prod is down", project: "tickp" });
    await building(h.store, "TP-1", ago(61));
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("run 1 opened");
    expect(f.launches).toHaveLength(1);
  });

  test("a past night lock is unlocked", () => {
    lock(new Date(Date.now() - MIN).toISOString());
    expect(nightLockedUntil()).toBeNull();
  });

  test("a team whose checkout is not on this machine prints its skip line and the next team still runs", async () => {
    const h = await local();
    t3();
    // `a` sorts before `t`, so the skipped team comes first and `t` still runs after it.
    expect((await addProject(h.run, "nowhere-os67", "--kind", "side", "--team", "a")).code).toBe(0);
    await building(h.store, "TP-1", ago(61));
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    const lines = res.out.trim().split("\n");
    expect(lines[0]).toBe("skip a: no checkout here");
    expect(lines.slice(1).join("\n")).toContain("role tick t architect: run 1 opened");
    const named = await h.run(["role", "tick", "--team", "a"]);
    expect(named.out.trim()).toBe("skip a: no checkout here");
  });

  test("an unknown --team exits 1 naming it, and stray arguments are refused", async () => {
    const h = await local();
    const res = await h.run(["role", "tick", "--team", "nope"]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("role tick nope: no team 'nope'");
    expect((await h.run(["role", "tick", "t"])).code).toBe(2);
  });
});

describe("ob role tick with a live bound thread", () => {
  test("one unread message opens a run, never queues into the bound thread, and points the row at the run", async () => {
    const h = await local();
    const f = t3();
    await bindSeat(h.store, f);
    await building(h.store, "TP-1", ago(61));
    const res = await h.run(["role", "tick"]);
    expect(res.err).toBe("");
    expect(res.code).toBe(0);
    expect(res.out).toContain("role tick t architect: run 1 opened");
    expect(f.launches).toHaveLength(1);
    expect(f.sends.filter((s) => s.threadId === "seat-1")).toEqual([]);
    const all = await runs(h.store);
    expect(all).toHaveLength(1);
    expect(all[0]!.thread_id).not.toBe("seat-1");
    expect((await storeAgentRegistry(h.store).read("architect-t"))?.session_id).toBe(all[0]!.thread_id);
    expect((await messages(h.store))[0]).toMatchObject({ read_by: "role-run-1" });
  });
});

describe("ob role tick with a run open on another machine", () => {
  test("role tick on a machine sharing a loopback T3 with another machine's open architect run writes the idle-repo message, leaves it unread and opens no second run", async () => {
    const h = await local();
    const f = t3();
    expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
    // The run belongs to another machine whose T3 has the same loopback URL as this one.
    const [opened] = await runs(h.store);
    expect(opened!.t3_host).toBe(t3BaseUrl());
    await h.store.q.update(h.store.t.roleRun).set({ machine: "other-box" }).where(eq(h.store.t.roleRun.id, opened!.id));
    // Its thread lives on the other box, so this T3 refuses to read it, as on the day of the incident.
    f.threads.splice(f.threads.findIndex((th) => th.threadId === opened!.thread_id), 1);
    await dispatchReady(h.store, "tickp", "ready work");
    const res = await h.run(["role", "tick"]);
    expect(res.err).toBe("");
    expect(res.code).toBe(0);
    expect(res.out).toContain("run 1 is open on other-box; message stored");
    const rows = await messages(h.store);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.client_key).toStartWith("tick:t:idle-repo:tickp:");
    expect(rows[0]!.read_by).toBeNull();
    const open = await runs(h.store);
    expect(open.map((r) => [r.id, r.ended_at])).toEqual([[1, null]]);
    expect(f.launches).toHaveLength(1);
    expect(f.sends).toHaveLength(0);
  });
});

test("only a unique recorded checkout can scope a path, and a slug alias stays ordinary", async () => {
  const { store } = await local();
  const { q, t } = store;
  const { ref, stamp, id } = await linkedBuilder(store, "tickp");
  const dir = join(home, "checkout");
  mkdirSync(join(dir, ".git"), { recursive: true });
  await setConfig(store, "repo_checkouts", JSON.stringify({ tickp: dir, alias: dir }));
  await q.update(t.spinoff).set({ repo: "alias" });
  expect(await recordStaleBuilder(store, "t", { ref, stamp })).toBeNumber();
  await q.update(t.spinoff).set({ repo: dir });
  expect(await recordStaleBuilder(store, "t", { ref, stamp })).toBeNull();
  const later = ago(62);
  await q.update(t.agent).set({ heartbeat_at: later });
  expect(await recordStaleBuilder(store, "t", { ref, stamp: `building@${later}` })).toBeNumber();
  expect(await messages(store)).toMatchObject([
    { architect_intent: null, project_id: null, item_id: null },
    { architect_intent: "work", project_id: "tickp", item_id: id },
  ]);
});

test("an unlinked legacy ref with spaces can still be submitted verbatim", async () => {
  const { store } = await local();
  await building(store, "legacy task", ago(61));
  const [finding] = await tickFindings(store, "t");
  expect(await recordStaleBuilder(store, "t", finding!)).toBeNumber();
  expect(await messages(store)).toMatchObject([{ ref: "legacy task", architect_intent: null }]);
});

async function heldTask(store: Store, projectId: string) {
  const source = await createItem(store, { type: "task", title: "source", projectId });
  const target = await createItem(store, { type: "task", title: "target", projectId });
  await addLink(store, source, "blocks", target);
  await updateArchitectPolicy(store, "t", { restartLocked: true });
  await closeItem(store, source);
  await updateArchitectPolicy(store, "t", { restartLocked: false });
  return (await getItem(store, target))!.ref ?? target;
}

for (const json of [false, true]) {
  async function releaseTick(h: Harness) {
    const f = t3();
    const ref = await heldTask(h.store, "tickp");
    lock(new Date(Date.now() + 60 * MIN).toISOString());
    expect((await h.run(["role", "tick"])).code).toBe(0);
    expect(await messages(h.store)).toEqual([]);
    rmSync(join(home, ".cache", "ob-good-night"));
    const args = ["role", "tick", ...(json ? ["--json"] : [])];
    const first = await h.run(args);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    const [message] = await messages(h.store);
    expect(message).toMatchObject({ ref, from_actor: "dependency-release", read_by: "role-run-1" });
    if (json) expect(JSON.parse(first.out).teams[0].written).toEqual([{ id: message!.id, kind: "dependency-release", ref }]);
    else expect(first.out).toContain(`role tick t: wrote #${message!.id} dependency-release ${ref}`);
    const retry = await h.run(args);
    expect(retry.code).toBe(0);
    if (json) expect(JSON.parse(retry.out).teams[0].written).toEqual([]);
    else expect(retry.out).not.toContain("wrote");
    expect(f.launches).toHaveLength(1);
    expect((await architectActivity(h.store, "t")).revision).toBe(1);
  }
  test(`local held task wakes once, json=${json}`, async () => releaseTick(await local()));
  test(`remote held task wakes once, json=${json}`, () => withApi(releaseTick), 60_000);
}

test("dependency releases accept only a scoped write and an empty object", async () => {
  const member = scopedUser("member");
  const reader = scopedUser("reader");
  reader.entry.families = ["next"];
  const outsider = scopedUser("outsider");
  outsider.entry.projects = ["beta"];
  await withScopedApi([member.entry, reader.entry, outsider.entry], async ({ store, call }) => {
    await addTeam(store, { name: "t" });
    await moveProject(store, "alpha", "t");
    const ref = await heldTask(store, "alpha");
    const path = "/teams/t/tick/dependency-releases";
    const post = (body: unknown, token = member.bearer, query = "") => call(path + query, { method: "POST", token, body });
    expect((await post({}, reader.bearer)).status).toBe(403);
    expect((await post({}, outsider.bearer)).status).toBe(404);
    expect((await post({}, member.bearer, "?team=t")).status).toBe(400);
    for (const body of [undefined, [], null, { close_occurrence: "fake" }, { ref }]) expect((await post(body)).status).toBe(400);
    await call(path, { token: member.bearer });
    expect((await call("/teams/t/tick", { token: member.bearer })).status).toBe(200);
    expect(await messages(store)).toEqual([]);
    expect(await post({})).toMatchObject({ status: 200, body: { written: [{ id: 1, kind: "dependency-release", ref }] } });
    expect(await post({})).toMatchObject({ status: 200, body: { written: [] } });
  });
}, 60_000);

for (const error of ["unknown_endpoint", "plain", "not_found", "forbidden", "timeout", "malformed"]) {
  test(`release response ${error} leaves unrelated findings and delivery running`, () => withApi(async h => {
    const f = t3();
    await building(h.store, "APP-13", ago(61));
    const res = await h.run(["role", "tick", "--json"]);
    expect(res.code).toBe(error === "unknown_endpoint" ? 0 : 1);
    expect(res.err.match(/dependency releases:/g) ?? []).toHaveLength(error === "unknown_endpoint" ? 0 : 1);
    expect(JSON.parse(res.out).teams[0]).toMatchObject({
      written: [{ kind: "stale-builder", ref: "APP-13" }],
      ended: [{ result: "kept", reason: "messages were just delivered to it" }],
    });
    expect(f.launches).toHaveLength(1);
    expect((await messages(h.store))[0]!.read_by).toBe("role-run-1");
  }, false, async req => {
    expect(req.method).toBe("POST");
    expect(req.body).toBe("{}");
    if (error === "timeout") throw new CallTimeoutError(req.url, 10);
    if (error === "malformed") return { status: 200, body: '{"written":[1]}' };
    return { status: error === "forbidden" ? 403 : 404,
      body: error === "plain" ? "unknown_endpoint" : JSON.stringify({ error: { code: error, message: "missing" } }) };
  }), 60_000);
}

test("a missing stale route fails the tick without an ordinary inbox retry", () => withApi(async h => {
  const f = t3();
  await linkedBuilder(h.store, "tickp");
  const result = await h.run(["role", "tick"]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("update the API");
  expect(await messages(h.store)).toEqual([]);
  expect(f.launches).toHaveLength(0);
}, true), 60_000);

test("only the scoped stale write can record work, with exactly the two lookup hints", async () => {
  const member = scopedUser("member");
  const reader = scopedUser("reader");
  reader.entry.families = ["next"];
  await withScopedApi([member.entry, reader.entry], async ({ store, call }) => {
    await addTeam(store, { name: "t" });
    await moveProject(store, "alpha", "t");
    const { ref, stamp, id } = await linkedBuilder(store, "alpha");
    const hint = { ref, stamp };
    const path = "/teams/t/tick";
    const post = (body: unknown, token = member.bearer, query = "") =>
      call(path + "/stale-builder" + query, { method: "POST", body, token });
    expect(await call(path, { token: member.bearer })).toMatchObject({
      status: 200, body: { findings: [{ ...hint, kind: "stale-builder" }] },
    });
    expect((await post(hint, reader.bearer)).status).toBe(403);
    expect((await post(hint, member.bearer, "?usage=pace")).status).toBe(400);
    for (const body of [
      null, [], {}, { ref }, { stamp }, { stamp, ref: 1 }, { stamp, ref: " " }, { ref, stamp: null },
      { ref, stamp: "building@invalid" }, { ref, stamp: "building@2024-02-31T00:00:00Z" },
      ...["actor", "body", "from", "now", "intent", "scope", "projectId", "itemId", "usage", "context", "stale_occurrence", "staleOccurrence"].map(k => ({ ...hint, [k]: "forged" })),
    ]) expect((await post(body)).status).toBe(400);
    expect(await post({ ref, stamp: `building@${ago(65)}` })).toMatchObject({ status: 200, body: { id: null } });
    expect(await messages(store)).toEqual([]);
    const ordinary = await call("/teams/t/inbox", { method: "POST", token: ADMIN_TOKEN, body: {
      role: "architect", from: "tick", body: "ordinary", ref, intent: "work", architect_intent: "work", item_id: id, project_id: "alpha",
    } });
    expect(ordinary.status).toBe(201);
    expect(await messages(store)).toMatchObject([{ architect_intent: null, project_id: null, item_id: null }]);
    expect(await store.q.select().from(store.t.architectActivity)).toEqual([]);
    expect(await post(hint)).toMatchObject({ status: 200, body: { id: 2 } });
    expect(await post(hint)).toMatchObject({ status: 200, body: { id: null } });
    expect((await architectActivity(store, "t")).revision).toBe(1);
    // Old scoped clients sent through the inbox, which stamps the caller as sender.
    const beat = ago(65);
    await store.q.update(store.t.agent).set({ heartbeat_at: beat });
    const older = { ref, stamp: `building@${beat}` };
    const sent = await call("/teams/t/inbox", { method: "POST", token: member.bearer, body: {
      role: "architect", from: "tick", body: "old alert", ref, client_key: tickClientKey("t", { kind: "stale-builder", ...older }),
    } });
    expect(sent.status).toBe(201);
    expect(await post(older)).toMatchObject({ status: 200, body: { id: null } });
    expect((await messages(store)).at(-1)).toMatchObject({ from_actor: "member", architect_intent: null });
    expect((await architectActivity(store, "t")).revision).toBe(1);
  });
}, 60_000);

describe("ob role tick, over the API", () => {
  test("a builder with a 61 minute old heartbeat: one tick row and one run; a second tick writes and starts nothing", () => withApi(staleBuilder), 60_000);
});

/** Run 1, the architect's, opened by `ob role start`, its thread quiet and its last turn `mins` minutes ago. */
async function quietRun(h: Harness, f: FakeT3Install, mins: number): Promise<RoleRun> {
  expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
  const [run] = await runs(h.store);
  const thread = f.threads.find((th) => th.threadId === run!.thread_id)!;
  thread.status = "idle";
  thread.activeRunId = null;
  await h.store.q.update(h.store.t.roleRun).set({ started_at: ago(mins) }).where(eq(h.store.t.roleRun.id, run!.id));
  return run!;
}

async function addStep(h: Harness, body: string, role = "architect"): Promise<number> {
  const res = await h.run(["role", "next", "t", role, "add", body, "--ticket", "APP-12", "-q"]);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
  return Number(res.out.trim());
}

async function stepRows(store: Store): Promise<Array<{ id: number; sent_runs: string; closed_at: string | null }>> {
  const t = store.t.roleStep;
  return (await store.q.select().from(t).orderBy(t.id)) as Array<{ id: number; sent_runs: string; closed_at: string | null }>;
}

const stepStart = async (h: Harness) => {
  const f = t3();
  const id = await addStep(h, "rebase the open branches");
  const res = await h.run(["role", "tick"]);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
  expect(res.out).toContain(`role tick t: wrote #1 architect next steps #${id}`);
  expect(res.out).toContain("role tick t architect: run 1 opened");
  expect(f.launches).toHaveLength(1);
  expect(f.launches[0]!.message).toContain(`#${id} rebase the open branches [APP-12]`);
  const [msg] = await messages(h.store);
  expect(msg).toMatchObject({ from_actor: "ob role tick", client_key: `role-step:t:architect:${id}:none@0`, read_by: "role-run-1" });
  expect((await stepRows(h.store)).map((s) => s.sent_runs)).toEqual(["[1]"]);
};

describe("ob role tick sends a role its planned next steps", () => {
  test("a quiet run 15 minutes after its last turn gets the step once; a second tick sends nothing more", async () => {
    const h = await local();
    const f = t3();
    const run = await quietRun(h, f, 15);
    const id = await addStep(h, "check the deploy");
    const first = await h.run(["role", "tick"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toContain(`role tick t: wrote #1 architect next steps #${id}`);
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]!.threadId).toBe(run.thread_id!);
    expect(f.sends[0]!.message).toContain(`#${id} check the deploy [APP-12]`);
    expect(f.sends[0]!.message).toContain("ob role next t architect done <id>");
    expect(await messages(h.store)).toMatchObject([{ client_key: `role-step:t:architect:${id}:${run.id}`, read_by: `role-run-${run.id}` }]);
    expect((await stepRows(h.store)).map((s) => s.sent_runs)).toEqual([`[${run.id}]`]);

    const second = await h.run(["role", "tick"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("role tick t: nothing new");
    expect(f.sends).toHaveLength(1);
    expect(await messages(h.store)).toHaveLength(1);
    expect(f.launches).toHaveLength(1);
  });

  test("a quiet run 10 minutes after its last turn gets nothing", async () => {
    const h = await local();
    const f = t3();
    await quietRun(h, f, 10);
    await addStep(h, "check the deploy");
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("role tick t: nothing new");
    expect(f.sends).toHaveLength(0);
    expect(await messages(h.store)).toEqual([]);
    expect((await stepRows(h.store)).map((s) => s.sent_runs)).toEqual(["[]"]);
  });

  test("a run with a turn in flight gets nothing, however old its start", async () => {
    const h = await local();
    const f = t3();
    const run = await quietRun(h, f, 30);
    f.threads.find((th) => th.threadId === run.thread_id)!.status = "running";
    await addStep(h, "check the deploy");
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    expect(f.sends).toHaveLength(0);
    expect(await messages(h.store)).toEqual([]);
  });

  test("a role with no open run and an open step gets a started run, and the step records it", async () => {
    await stepStart(await local());
  });

  test("a step outlives an idle end: the next tick starts a second run, and after two runs it is not sent again", async () => {
    const h = await local();
    const f = t3();
    const id = await addStep(h, "rebase the open branches");
    const endRun = (runId: number) =>
      h.store.q.update(h.store.t.roleRun).set({ ended_at: new Date().toISOString(), end_reason: "idle" }).where(eq(h.store.t.roleRun.id, runId));
    expect((await h.run(["role", "tick"])).code).toBe(0);
    await endRun(1);

    const second = await h.run(["role", "tick"]);
    expect(second.err).toBe("");
    expect(second.code).toBe(0);
    expect(second.out).toContain(`role tick t: wrote #2 architect next steps #${id}`);
    expect(f.launches).toHaveLength(2);
    expect((await messages(h.store)).map((m) => m.client_key)).toEqual([`role-step:t:architect:${id}:none@0`, `role-step:t:architect:${id}:none@1`]);
    expect((await stepRows(h.store)).map((s) => s.sent_runs)).toEqual(["[1,2]"]);
    await endRun(2);

    const third = await h.run(["role", "tick"]);
    expect(third.code).toBe(0);
    expect(f.launches).toHaveLength(2);
    expect(await messages(h.store)).toHaveLength(2);
    expect((await h.run(["role", "next", "t", "architect"])).out).toContain("sent twice, not done");
  });

  test("a T3 read that fails is a warning for that role, and the rest of the tick still runs", async () => {
    const h = await local();
    const f = t3();
    await quietRun(h, f, 30);
    await addStep(h, "check the deploy");
    const read = f.seam.read;
    f.seam.read = async () => {
      throw new Error("T3 is out of reach");
    };
    try {
      const res = await h.run(["role", "tick"]);
      expect(res.err).toContain("role tick t: steps: architect: T3 is out of reach");
      // The findings pass still ran; the exit 1 is the end pass, which could not check the run either.
      expect(res.out).toContain("role tick t: nothing new");
      expect(res.out).toContain("role tick t architect: run 1 not checked (T3 is out of reach)");
      expect(res.code).toBe(1);
      expect(await messages(h.store)).toEqual([]);
    } finally {
      f.seam.read = read;
    }
  });

  test("a step already sent to two runs is not sent again, and no T3 call is made", async () => {
    const h = await local();
    const id = await addStep(h, "check the deploy");
    await h.store.q.update(h.store.t.roleStep).set({ sent_runs: "[1,2]" }).where(eq(h.store.t.roleStep.id, id));
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.code).toBe(0);
    expect(res.out.trim()).toBe("role tick t: nothing new");
    expect(seam.calls).toEqual([]);
    expect(await messages(h.store)).toEqual([]);
    // The brief still lists it, marked, until it is closed.
    expect((await h.run(["role", "next", "t", "architect"])).out).toContain("sent twice, not done");
  });

  test("under the night lock an open step writes, starts and sends nothing", async () => {
    const h = await local();
    await addStep(h, "check the deploy");
    lock(`${new Date(Date.now() + 6 * 60 * MIN).toISOString()}\n`);
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.code).toBe(0);
    expect(res.out.trim()).toBe("role tick t: nothing new");
    expect(seam.calls).toEqual([]);
    expect(await messages(h.store)).toEqual([]);
    expect(await runs(h.store)).toEqual([]);
  });

  test("a closed step is not sent", async () => {
    const h = await local();
    const id = await addStep(h, "check the deploy");
    expect((await h.run(["role", "next", "t", "architect", "done", String(id)])).code).toBe(0);
    const seam = countingSeam();
    let res: CliResult;
    try {
      res = await h.run(["role", "tick"]);
    } finally {
      seam.restore();
    }
    expect(res.out.trim()).toBe("role tick t: nothing new");
    expect(seam.calls).toEqual([]);
    expect(await messages(h.store)).toEqual([]);
  });

  test("a sentinel step starts the sentinel, not the architect", async () => {
    const h = await local();
    const f = t3();
    const id = await addStep(h, "watch the merge order", "sentinel");
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain(`role tick t: wrote #1 sentinel next steps #${id}`);
    expect((await runs(h.store)).map((r) => r.role)).toEqual(["sentinel"]);
    expect(f.launches).toHaveLength(1);
  });

  test("over the API: a role with no open run and an open step gets a started run", () => withApi(stepStart), 60_000);
});

describe("tickFindings on a fixed clock", () => {
  const NOW = new Date("2026-11-19T12:00:00.000Z");

  test("stale at 61 minutes, not at 60; a building row with no agent row is stale on its launch", async () => {
    const h = await local();
    await building(h.store, "TP-1", ago(61, NOW));
    await building(h.store, "TP-2", ago(60, NOW));
    await h.store.q.insert(h.store.t.spinoff).values({
      ticket_ref: "TP-3",
      repo: "tickp",
      branch: "tp-3",
      worktree: "/wt/tp-3",
      mode: "interactive",
      brief: "b",
      status: "launched",
      launcher: "t3",
      request_at: ago(90, NOW),
      launched_at: ago(90, NOW),
    });
    const found = await tickFindings(h.store, "t", NOW);
    expect(found.map((f) => [f.kind, f.ref, f.stamp])).toEqual([
      ["stale-builder", "TP-1", `building@${ago(61, NOW)}`],
      ["stale-builder", "TP-3", `building@${ago(90, NOW)}`],
    ]);
    expect(found[1]!.body).toContain("it launched 90 minutes ago");
    expect(found[1]!.body).toContain("no builder has checked in");
    expect(tickClientKey("t", found[0]!)).toBe(`tick:t:stale-builder:TP-1:building@${ago(61, NOW)}`);
  });

  test("OS-82: only t3 rows are stale builders; omnishell rows and rows with no launcher are retired and give nothing", async () => {
    const h = await local();
    await building(h.store, "OLD-1", ago(120, NOW), "tickp", "omnishell");
    await building(h.store, "OLD-2", ago(120, NOW), "tickp", null);
    await building(h.store, "TP-9", ago(120, NOW));
    expect((await tickFindings(h.store, "t", NOW)).map((f) => [f.kind, f.ref])).toEqual([["stale-builder", "TP-9"]]);
  });

  test("a stale row in another team's repo is not this team's", async () => {
    const h = await local();
    await building(h.store, "XX-1", ago(120, NOW), "elsewhere");
    expect(await tickFindings(h.store, "t", NOW)).toEqual([]);
  });

  test("a project with a live spinoff row is not idle, and a flake with a live row is not reported", async () => {
    const h = await local();
    const flake = await createItem(h.store, { type: "task", title: "flaky", projectId: "tickp", priority: PRIORITY_FLAKE });
    await dispatchReady(h.store, "tickp", "ready");
    await h.store.q.insert(h.store.t.spinoff).values({
      ticket_ref: flake,
      item_id: flake,
      repo: "tickp",
      branch: "f",
      worktree: "/wt/f",
      mode: "interactive",
      brief: "b",
      status: "pending",
      request_at: NOW.toISOString(),
    });
    expect(await tickFindings(h.store, "t", NOW)).toEqual([]);
  });
});

// --- OS-213: a builder thread past 200k context ------------------------------------------------------------------

/** The fake usage source: T3's state db under the case's $HOME, one provider turn per thread with its context. */
function t3Usage(byThread: Record<string, number>): void {
  mkdirSync(join(home, ".t3", "userdata"), { recursive: true });
  const file = join(home, ".t3", "userdata", "statev2.sqlite");
  rmSync(file, { force: true });
  const db = new Database(file, { create: true });
  db.run("create table orchestration_v2_projection_provider_turns (thread_id text, payload_json text)");
  for (const [thread, used] of Object.entries(byThread)) {
    db.run("insert into orchestration_v2_projection_provider_turns values (?, ?)", [thread, JSON.stringify({ tokenUsage: { usedTokens: used } })]);
  }
  db.close();
}

describe("OS-213: builder context", () => {
  const row = (ref: string, thread: string | null, over: Partial<{ status: string; launcher: string | null }> = {}) => ({
    id: 1,
    ticket_ref: ref,
    status: "launched",
    branch: ref.toLowerCase(),
    worktree: `/wt/${ref.toLowerCase()}`,
    launcher: "t3",
    t3_thread_id: thread,
    ...over,
  });

  test("a building t3 thread at the cap is one finding keyed on its thread; under it, unread, handed off or not t3 gives none", () => {
    const ctx: Record<string, number | null> = { a: 200_000, b: 199_999, c: 250_000, d: null, e: 300_000 };
    const found = builderContextFindings(
      [row("TP-1", "a"), row("TP-2", "b"), row("TP-3", "c", { status: "ready-for-gate" }), row("TP-4", "d"), row("TP-5", "e", { launcher: "omnishell" }), row("TP-6", null)],
      (id) => ctx[id] ?? null,
      200_000,
    );
    expect(found.map((f) => [f.kind, f.ref, f.stamp])).toEqual([["builder-context", "TP-1", "context@a"]]);
    expect(found[0]!.body).toContain("is at 200k context, past 200k");
    expect(found[0]!.body).toContain("ob spinoff brief TP-1");
    expect(found[0]!.body).toContain("ob does not relaunch it for you, and it does not watch a thread opened by hand");
  });

  test("through `ob role tick`: a thread under 200k gets nothing; past it, the relaunch prompt once", async () => {
    const h = await local();
    t3();
    await building(h.store, "TP-1", ago(5));
    const { eq } = await import("drizzle-orm");
    await h.store.q.update(h.store.t.spinoff).set({ t3_thread_id: "builder-1" }).where(eq(h.store.t.spinoff.ticket_ref, "TP-1"));

    t3Usage({ "builder-1": 199_000 });
    const under = await h.run(["role", "tick"]);
    expect(under.code).toBe(0);
    expect(under.out).not.toContain("builder-context");
    expect(await messages(h.store)).toEqual([]);

    t3Usage({ "builder-1": 231_000 });
    const over = await h.run(["role", "tick"]);
    expect(over.code).toBe(0);
    expect(over.out).toContain("role tick t: wrote #1 builder-context TP-1");
    const again = await h.run(["role", "tick"]);
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("builder-context");

    const rows = await messages(h.store);
    expect(rows.map((m) => [m.ref, m.client_key])).toEqual([["TP-1", "tick:t:builder-context:TP-1:context@builder-1"]]);
    expect(rows[0]!.body).toContain("TP-1's builder thread builder-1 is at 231k context, past 200k");
  });
});

// The idle-project finding says an item "would dispatch today", so it applies the dispatch gate's usage lines: past
// the pace line a medium item is refused, past the critical-only line everything but a critical item is.
describe("the idle-project finding under the dispatch gate's usage lines", () => {
  let savedCache: string | undefined;
  beforeEach(() => {
    savedCache = process.env.OB_USAGE_T3_CACHE;
  });
  afterEach(() => {
    if (savedCache === undefined) delete process.env.OB_USAGE_T3_CACHE;
    else process.env.OB_USAGE_T3_CACHE = savedCache;
  });

  /** A fresh usage cache: `usedPercent` used with almost none of the week gone (ahead past 10 points from 11%). */
  function usageCache(usedPercent: number): void {
    const file = join(home, "usage.json");
    const now = Date.now();
    const resetsAt = new Date(now + 7 * 24 * 60 * MIN - MIN).toISOString();
    writeFileSync(file, JSON.stringify({ usageLimits: { checkedAt: new Date(now - MIN).toISOString(), windows: [{ id: "seven_day", usedPercent, resetsAt, windowDurationMins: 10080 }] } }));
    process.env.OB_USAGE_T3_CACHE = file;
  }

  test("ob role tick, more than 10 points ahead: a medium top item is not said to dispatch today", async () => {
    const h = await local();
    t3();
    await dispatchReady(h.store, "tickp", "medium work", PRIORITY_MEDIUM);
    usageCache(50);
    expect(dispatchUsage()).toEqual({ criticalOnly: false, paceAhead: true });
    const res = await h.run(["role", "tick"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("role tick t: nothing new");
    expect(await messages(h.store)).toEqual([]);
  });

  test("ahead, a Today-ranked medium item is passed over for the high item behind it; critical-only names only a critical one", async () => {
    const h = await local();
    const medium = await dispatchReady(h.store, "tickp", "medium work", PRIORITY_MEDIUM);
    await setTodayRank(h.store, medium, 1);
    const high = await dispatchReady(h.store, "tickp", "high work", PRIORITY_HIGH);
    const now = new Date();
    const named = async (usage: Parameters<typeof tickFindings>[3]) => (await tickFindings(h.store, "t", now, usage)).map((f) => f.stamp.split("@")[0]);

    expect(await named(NO_USAGE_LINE)).toEqual([medium]);
    expect(await named({ criticalOnly: false, paceAhead: true })).toEqual([high]);
    expect(await named({ criticalOnly: true, paceAhead: false })).toEqual([]);
    const critical = await dispatchReady(h.store, "tickp", "critical work", PRIORITY_CRITICAL);
    expect(await named({ criticalOnly: true, paceAhead: false })).toEqual([critical]);
  });

  test("the API reader takes the client's read as ?usage=critical|pace and refuses anything else", async () => {
    const h = await local();
    await dispatchReady(h.store, "tickp", "medium work", PRIORITY_MEDIUM);
    expect((await roleTickFindings(h.store, "t")).findings.map((f) => f.kind)).toEqual(["idle-repo"]);
    expect((await roleTickFindings(h.store, "t", "critical")).findings).toEqual([]);
    await expect(roleTickFindings(h.store, "t", "ahead")).rejects.toThrow("'usage' must be critical or pace");
  });

  test(
    "over the API, more than 10 points ahead: the medium top item is not named",
    () =>
      withApi(async (h) => {
        t3();
        await dispatchReady(h.store, "tickp", "medium work", PRIORITY_MEDIUM);
        usageCache(50);
        const res = await h.run(["role", "tick"]);
        expect(res.code).toBe(0);
        expect(await messages(h.store)).toEqual([]);
      }),
    60_000,
  );
});

// A failed T3 send while pausing or resuming a conflict's loser: the row keeps its status, the sentinel has an unread
// message saying what to do by hand, and the next pass is not stuck behind it. Real git on a throwaway bare origin.
describe("role tick conflicts when the send to the loser's thread fails", () => {
  function git(dir: string, ...args: string[]): string {
    const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }

  function branch(clone: string, name: string, line: string, from = "main"): void {
    git(clone, "checkout", "-q", "-B", name, from);
    writeFileSync(join(clone, "f.txt"), `${line}\n`);
    git(clone, "commit", "-q", "-am", `edit on ${name}`);
    git(clone, "push", "-q", "-f", "origin", name);
    git(clone, "checkout", "-q", "main");
  }

  /** Team `t` on project `cfp` checked out at a fresh clone; rows 1 (high, thread bt-1) and 2 (urgent, thread bt-2) conflict. */
  async function world() {
    const root = mkdtempSync(join(home, "repo-"));
    const origin = join(root, "origin.git");
    const clone = join(root, "cfp");
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(root, "clone", "-q", origin, clone);
    git(clone, "checkout", "-q", "-B", "main");
    writeFileSync(join(clone, "f.txt"), "base\n");
    git(clone, "add", "-A");
    git(clone, "commit", "-q", "-m", "base");
    git(clone, "push", "-q", "origin", "main");
    const dbPath = freshDbPath();
    const store = sqliteStoreFor(openDb(dbPath, { create: true }));
    const run = (args: string[]) => runCli(dbPath, args);
    expect((await addProject(run, "cfp", "--kind", "side", "--team", "t")).code).toBe(0);
    await setConfig(store, "repo_checkouts", JSON.stringify({ cfp: clone }));
    for (const [i, [ref, name, priority]] of ([["APP-1", "a", PRIORITY_HIGH], ["APP-2", "b", PRIORITY_CRITICAL]] as const).entries()) {
      const id = await createItem(store, { type: "task", title: ref, body: "b", projectId: "cfp", priority });
      await store.q.insert(store.t.spinoff).values({ ticket_ref: ref, item_id: id, repo: "cfp", branch: name, worktree: `/wt/${name}`, mode: "interactive", brief: "b", status: "launched", launcher: "t3", t3_thread_id: `bt-${i + 1}`, request_at: new Date().toISOString() });
      branch(clone, name, `edit ${name}`);
    }
    fake = installFakeT3([clone]);
    return { clone, run, store };
  }

  /** Make every send to `thread` throw while `failing.on` is true. */
  function failSendsTo(f: FakeT3Install, thread: string): { on: boolean } {
    const failing = { on: true };
    const send = f.seam.send.bind(f.seam);
    f.seam.send = async (input) => {
      if (failing.on && input.threadId === thread) throw new Error("T3 refused the send");
      return send(input);
    };
    return failing;
  }

  /** APP-2 squash-lands on main and its row moves on, so APP-1 is due its resume. */
  async function winnerLands(w: Awaited<ReturnType<typeof world>>): Promise<void> {
    git(w.clone, "merge", "-q", "--squash", "origin/b");
    git(w.clone, "commit", "-q", "-m", "land b");
    git(w.clone, "push", "-q", "origin", "main");
    await w.store.q.update(w.store.t.spinoff).set({ status: "ready-for-gate" }).where(eq(w.store.t.spinoff.ticket_ref, "APP-2"));
  }

  const statusOf = async (store: Store, ref: string): Promise<string> =>
    ((await store.q.select().from(store.t.spinoff).where(eq(store.t.spinoff.ticket_ref, ref)))[0] as { status: string }).status;
  const sentinel = async (store: Store) => (await messages(store)).filter((m) => m.role === "sentinel");

  test("a failed pause send warns, keeps the row launched, posts the pair as unreached, and the row still resumes later", async () => {
    const w = await world();
    const failing = failSendsTo(fake!, "bt-1");

    const first = await w.run(["role", "tick"]);
    expect(first.code).toBe(0);
    expect(first.err).toContain("conflicts: pause of APP-1 failed: T3 refused the send");
    expect(await statusOf(w.store, "APP-1")).toBe("launched");
    const posted = await sentinel(w.store);
    expect(posted).toHaveLength(1);
    expect(first.out).toContain(`role tick t: wrote #${posted[0]!.id} `);
    expect(posted[0]!.body).toContain("APP-1 (row 1) did not take ob's pause message: pause it by hand, and resume it after APP-2 lands.");

    // Unchanged heads: the pair is not posted again and the failed send is not retried every tick.
    const second = await w.run(["role", "tick"]);
    expect(second.code).toBe(0);
    expect(await sentinel(w.store)).toHaveLength(1);

    // Once the winner lands and the thread takes messages again, the loser is told to go on, as after a delivered pause.
    await winnerLands(w);
    failing.on = false;
    const third = await w.run(["role", "tick"]);
    expect(third.code).toBe(0);
    expect(third.out).toContain("resume: APP-1 after APP-2");
    expect(fake!.sends.filter((s) => s.threadId === "bt-1").map((s) => s.clientRequestId)).toEqual([`ob-resume-bt-1-1-2-${posted[0]!.id}`]);
    expect(await statusOf(w.store, "APP-1")).toBe("launched");
  }, 60_000);

  test("a failed resume send warns, keeps the row launched, posts a by-hand resume once, and closes the pause", async () => {
    const w = await world();
    const failing = failSendsTo(fake!, "bt-1");
    failing.on = false;
    expect((await w.run(["role", "tick"])).code).toBe(0);
    expect(fake!.sends.filter((s) => s.threadId === "bt-1")).toHaveLength(1);

    await winnerLands(w);
    failing.on = true;
    const resumed = await w.run(["role", "tick"]);
    expect(resumed.code).toBe(0);
    expect(resumed.err).toContain("conflicts: resume of APP-1 failed: T3 refused the send");
    expect(resumed.out).toContain("resume: APP-1 after APP-2");
    expect(await statusOf(w.store, "APP-1")).toBe("launched");
    const notice = (await sentinel(w.store)).find((m) => m.client_key?.startsWith("resume:"));
    expect(resumed.out).toContain(`role tick t: wrote #${notice!.id} resume: APP-1 after APP-2`);
    expect(notice?.body).toContain("resume: APP-1 (row 1) can go on; APP-2 no longer running, but ob could not tell its builder: resume it by hand.");

    // The pause is closed: a later tick neither resends nor posts the notice twice.
    failing.on = false;
    const after = await w.run(["role", "tick"]);
    expect(after.code).toBe(0);
    expect(after.err).not.toContain("resume of APP-1");
    expect(fake!.sends.filter((s) => s.threadId === "bt-1")).toHaveLength(1);
    expect((await sentinel(w.store)).filter((m) => m.client_key?.startsWith("resume:"))).toHaveLength(1);
  }, 60_000);
});

for (const api of [false, true]) {
  test(`quiet ticks discard old retries and new work wakes once (api=${api})`, async () => {
    const check = async (h: Harness) => {
      const f = t3();
      const start = ["role", "start", "t", "architect"];
      expect((await h.run(start)).code).toBe(0);
      expect((await h.run(["role", "note", "t", "architect", "--body", "pending note"])).code).toBe(0);
      const ended = await h.run(["role", "end", "t", "architect", "--reason", "context", "--json"]);
      expect(ended.code).toBe(0);
      expect(JSON.parse(ended.out).run.end_reason).toBe("context");
      const tick = ["role", "tick", "--team", "t", "--json"];
      for (const attempts of [1, 2]) {
        await setConfig(h.store, "role_handoff_t", JSON.stringify({ attempts, predecessor: 1, endedAt: new Date().toISOString() }));
        expect((await h.run(tick)).code).toBe(0);
        expect(await getConfig(h.store, "role_handoff_t")).toBe("null");
      }
      expect((await h.run(tick)).code).toBe(0);
      expect(f.launches).toHaveLength(1);
      expect((await runs(h.store))[0]!.note_shown_at).toBeNull();
      expect((await h.run(["send", "t", "architect", "fresh work"])).code).toBe(0);
      expect((await h.run(tick)).code).toBe(0);
      expect(f.launches).toHaveLength(2);
      expect(f.launches.at(-1)!.message).toContain("fresh work");
      expect((await messages(h.store))[0]!.read_at).not.toBeNull();
      expect(f.launches.at(-1)!.message).toContain("pending note");
    };
    if (api) await withApi(check);
    else await check(await local());
  });
}

test("ambiguous response keeps the marker until the exact launch is found", async () => {
  const h = await local();
  const f = t3();
  await h.run(["role", "start", "t", "architect"]);
  const thread = f.threads[0]!;
  const [run] = await runs(h.store);
  const { storeRoleBackend } = await import("../../../apps/cli/src/commands/role.ts");
  const b = storeRoleBackend(h.store);
  expect((await h.run(["role", "end", "t", "architect", "--reason", "context"])).code).toBe(0);
  const marked = await b.mark("t", "architect", t3BaseUrl(), run!.machine!);
  await setConfig(h.store, "role_handoff_t", JSON.stringify({
    attempts: 1, predecessor: 1, predecessorThread: thread.threadId, endedAt: new Date().toISOString(),
    launch: { machine: run!.machine, t3_host: t3BaseUrl(), startedAt: marked.run.started_at, runId: marked.run.id,
      projectId: thread.projectId, clientRequestId: "lost", title: "architect", noteRun: null, inboxIds: [], steps: [] },
  }));
  expect((await h.run(["role", "start", "t", "architect"])).code).toBe(1);
  const tick = ["role", "tick", "--team", "t"];
  expect((await h.run(tick)).code).toBe(1);
  expect((await runs(h.store))[1]!.thread_id).toBeNull();
  f.threads.push({ ...thread, threadId: "found", settled: false, title: "lost" });
  expect((await h.run(tick)).code).toBe(0);
  expect((await runs(h.store))[1]!.thread_id).toBe("found");
  expect(f.launches).toHaveLength(1);
});
