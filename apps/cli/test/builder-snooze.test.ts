import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerAgent } from "../../../platform/cli-coord/src/agent.ts";
import { acquireLease } from "../../../platform/cli-coord/src/lease.ts";
import { createObApi } from "../src/api/server.ts";
import type { ApiTransport } from "../src/api/client.ts";
import { openDb } from "../src/db.ts";
import { asStore } from "../src/db/store.ts";
import type { T3Thread } from "../src/t3/client.ts";
import { settleSweep, renderSettleSweep, type SweepRows } from "../src/t3/settle-sweep.ts";
import { installFakeT3, type FakeT3Install } from "./fake-t3.ts";
import { runCli } from "./helpers.ts";

const start = Date.parse("2026-02-01T12:00:00Z");
const iso = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const home = mkdtempSync(join(tmpdir(), "snooze-"));
const path = join(home, "linked");
const root = join(home, ".local", "state", "omnislash", "builder-snooze");
const oldHome = process.env.HOME;
beforeAll(() => {
  process.env.HOME = home;
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[key];
  for (const args of [["init", "-b", "main"], ["commit", "--allow-empty", "-m", "base"], ["worktree", "add", "-b", "topic", path]]) {
    const p = Bun.spawnSync(["git", "-C", home, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { env });
    if (p.exitCode) throw Error(p.stderr.toString());
  }
});
afterAll(() => {
  process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
});

let fake: FakeT3Install;
let rows: SweepRows;
let head: T3Thread;
let writes: Record<string, unknown>[];
let override: (name: string, args: Record<string, unknown>) => unknown;
let refresh: () => Promise<SweepRows>;
let seconds: number;
beforeEach(() => {
  seconds = 0;
  fake = installFakeT3([home]);
  rows = {
    spinoffs: [{ id: 1, branch: "topic", ticket_ref: "fixture", repo: "example", worktree: path, agent_id: null, status: "launched", t3_thread_id: "thread" }],
    agents: [{ id: "fixture", ticket: "fixture", branch: "topic", worktree: path, launcher: "t3", session_id: "thread" }],
    leases: [{ resource: "ticket:fixture", holder: "fixture", expired: false }, { resource: "worktree:" + path, holder: "fixture", expired: true }],
    roleThreads: [],
  };
  head = { threadId: "thread", projectId: "proj-0", title: "build", branch: "topic", worktreePath: path, status: "completed", latestRunId: "run",
    activeRunId: null, pendingRequestCount: 0, model: "model", providerInstanceId: "provider", settled: false, archived: false, parentThreadId: null,
    snoozed: false, snoozedUntil: null, itemCount: 1 };
  fake.threads.push(head);
  fake.messages.set("thread", [{ position: 0, type: "user_message", itemId: "msg", createdBy: "user", status: "completed", updatedAt: iso(-1801), text: "private input" }]);
  writes = [];
  override = () => undefined;
  refresh = async () => structuredClone(rows);
  fake.seam.external = {
    sweepEnvironment: async () => "environment",
    async callTool<T>(name: string, args: Record<string, unknown> = {}) {
      if (name === "t3_environment_read") return { environmentId: "environment" } as T;
      if (name === "t3_thread_organize") writes.push(args);
      const result = override(name, args);
      if (result !== undefined) return await result as T;
      const h = fake.threads.find(t => t.threadId === args.threadId)!;
      if (name === "t3_thread_read") {
        const items = (fake.messages.get(h.threadId) ?? []).filter(i => i.position > Number(args.afterPosition ?? -1));
        const page = items.slice(0, Number(args.limit));
        return { thread: { ...h }, recentRuns: [{ runId: h.latestRunId, status: h.status }], items: page, nextPosition: page.at(-1)?.position ?? null, hasMore: page.length < items.length } as T;
      }
      if (name === "t3_queue") return { items: fake.queued.get(h.threadId) ?? [], nextCursor: null } as T;
      if (name === "list_thread_pull_requests") return { pullRequests: [], nextCursor: null } as T;
      if (name !== "t3_thread_organize") throw Error("unexpected tool");
      h.snoozed = true;
      h.updatedAt = iso(seconds);
      h.snoozedUntil = String(args.snoozedUntil);
      return { sequence: 1 } as T;
    },
  };
});
afterEach(() => {
  fake.restore();
  rmSync(root, { recursive: true, force: true });
});

function wake() {
  head.snoozed = false;
  head.snoozedUntil = null;
}
function sweep(at = 0, dryRun = false, timeoutMs = 10000) {
  seconds = at;
  if (head.snoozedUntil && Date.parse(head.snoozedUntil) <= start + at * 1000) wake();
  return settleSweep({ rows, seam: fake.seam, refresh, nowMs: start + at * 1000, dryRun, receiptRoot: root, timeoutMs });
}

for (const [at, renew] of [[1499, false], [1500, true], [1785, true], [1800, true], [2099, true], [2100, false]] as const) {
  test(`renewal window at ${at} seconds with a hidden thread and restart`, async () => {
    const snapshot = structuredClone(rows);
    const dry = await sweep(0, true);
    expect(dry.wouldSnooze).toBe(1);
    expect(renderSettleSweep(dry)).toContain(iso(2100));
    expect(existsSync(root)).toBeFalse();
    expect((await sweep()).snoozed).toBe(1);
    expect(writes).toEqual([{ threadId: "thread", action: "snooze", snoozedUntil: iso(2100) }]);
    fake.seam.list = async () => ({ threads: [], projectId: "proj-0", total: 0, nextCursor: null });
    expect((await sweep(at)).renewed).toBe(Number(renew));
    expect((await sweep(at)).kept).toBe(1);
    expect(writes).toHaveLength(renew ? 2 : 1);
    if (renew) expect(head.snoozedUntil).toBe(iso(at + 2100));
    expect(rows).toEqual(snapshot);
    expect(head.settled).toBeFalse();
    expect(fake.interrupts).toEqual([]);
  });
}

test("missed sweep requires a full visible observation and another 25 minutes", async () => {
  await sweep();
  expect((await sweep(4000)).kept).toBe(1);
  expect((await sweep(5499)).kept).toBe(1);
  expect((await sweep(5500)).snoozed).toBe(1);
});
for (const change of ["wake", "manual", "notification", "watch", "activity"]) {
  test(`${change} prevents another attempt for the run`, async () => {
    await sweep();
    if (change === "wake") wake();
    if (change === "manual") head.snoozedUntil = iso(5000);
    if (change === "watch") override = name => name === "list_thread_pull_requests" ? { pullRequests: [{ watching: true }], nextCursor: null } : undefined;
    const item = fake.messages.get("thread")![0]!;
    if (change === "notification") Object.assign(item, { type: "notification", status: "pending" });
    if (change === "activity") item.itemId = "new";
    expect((await sweep(1800)).kept).toBe(1);
    override = () => undefined;
    item.status = "completed";
    await sweep(6000);
    await sweep(9000);
    expect(writes).toHaveLength(1);
  });
}
test("new completed run waits a full interval after the previous deadline", async () => {
  await sweep();
  head.latestRunId = "next";
  wake();
  expect((await sweep(4199)).kept).toBe(1);
  expect((await sweep(4200)).snoozed).toBe(1);
});
test("concurrent clients serialize before the first read", async () => {
  await Promise.all([sweep(), sweep()]);
  expect(writes).toHaveLength(1);
});
for (const failure of ["timeout", "thrown", "missing deadline", "different deadline", "missing sequence"]) {
  test(`unconfirmed ${failure} cannot retry even after expiry`, async () => {
    override = name => {
      if (name !== "t3_thread_organize") return;
      if (failure === "timeout") return new Promise(() => {});
      if (failure === "thrown") throw Error("private");
      if (failure === "different deadline") Object.assign(head, { snoozed: true, snoozedUntil: iso(2300) });
      return failure === "missing sequence" ? {} : { sequence: 1 };
    };
    expect((await sweep(0, false, 50)).failed).toBe(1);
    override = () => undefined;
    for (const at of [1800, 4200, 9000]) expect((await sweep(at)).kept).toBe(1);
    expect(writes).toHaveLength(1);
  });
}
for (const damage of ["lost", "corrupt"]) {
  test(`${damage} receipt cannot transfer ownership`, async () => {
    await sweep();
    const dir = join(root, readdirSync(root)[0]!);
    const file = join(dir, readdirSync(dir).find(f => f.endsWith(".json"))!);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("private input");
    if (damage === "lost") rmSync(file);
    else writeFileSync(file, "{}");
    await sweep(1800);
    await sweep(9000);
    expect(writes).toHaveLength(1);
  });
}

test("each unsafe header keeps the thread", async () => {
  const original = { ...head };
  for (const patch of [
    { pendingRequestCount: undefined }, { pendingRequestCount: 1 }, { pendingQuestionRequestIds: ["id"] }, { pendingQuestionRequestIds: {} },
    { activeRunId: undefined }, { activeRunId: "active" }, { pinned: true }, { lastErrorClass: "usage_limit" }, { usageLimitResetAt: iso(2000) },
    { blockedOnThreadWait: true }, { blockedOnThreadWait: 0 }, { pendingBackgroundTasks: [{}] }, { pendingBackgroundTasks: "" },
    { archivedAt: iso(-60) }, { settledAt: iso(-60) }, { readOnly: true }, { movedTo: {} },
    { status: "idle" }, { status: "running" }, { latestRunId: "" }, { parentThreadId: "thread" }, { parentThreadId: "unknown" },
    { worktreePath: home }, { branch: "other" }, { title: "team · muse" },
  ]) {
    Object.assign(head, patch);
    expect((await sweep()).kept).toBe(1);
    for (const key of Object.keys(patch)) Reflect.deleteProperty(head, key);
    Object.assign(head, original);
  }
  expect(writes).toHaveLength(0);
  Object.assign(head, { pendingBackgroundTasks: null, pendingQuestionRequestIds: [], blockedOnThreadWait: null });
  expect((await sweep()).snoozed).toBe(1);
});
test("incomplete queue, pagination, cursors, pending inputs and undated or recent humans", async () => {
  for (const [tool, pages] of [
    ["t3_queue", [{}, { items: [] }, { items: [], nextCursor: 1 }, { items: [{}], nextCursor: null }]],
    ["list_thread_pull_requests", [{}, { pullRequests: [] }, { pullRequests: [{}], nextCursor: null }, { pullRequests: [], nextCursor: "loop" }]],
  ] as const) {
    for (const page of pages) {
      override = name => name === tool ? page : undefined;
      expect((await sweep()).kept).toBe(1);
    }
  }
  override = () => undefined;
  const item = fake.messages.get("thread")![0]!;
  for (const patch of [{ updatedAt: undefined }, { updatedAt: iso(-1800) }, { createdBy: "agent", status: "pending" }, { type: "notification", status: "waiting" }]) {
    Object.assign(item, patch);
    expect((await sweep()).kept).toBe(1);
  }
  expect(writes).toHaveLength(0);
});

for (const change of ["session", "holder", "other lease", "duplicate", "reuse", "launching", "pending", "role", "seat", "title", "run", "ancestor", "queue", "human", "watch", "settled"]) {
  test(`fresh check catches ${change} before sending`, async () => {
    refresh = async () => {
      const copy = structuredClone(rows);
      const s = copy.spinoffs[0]!;
      if (change === "session") copy.agents[0]!.session_id = "elsewhere";
      if (change === "holder") copy.leases[0]!.holder = null;
      if (change === "other lease") copy.leases.push({ resource: "ticket:other", holder: "fixture", expired: false });
      if (change === "duplicate") copy.spinoffs.push({ ...s });
      if (change === "reuse") copy.spinoffs.push({ ...s, t3_thread_id: "other" });
      if (change === "launching" || change === "pending") s.status = change;
      if (change === "role") copy.roleThreads.push("thread");
      if (change === "seat") copy.agents.push({ ...copy.agents[0]!, id: "sentinel-example" });
      if (change === "title") head.title = "team · architect";
      if (change === "run") head.latestRunId = "new";
      if (change === "ancestor") head.parentThreadId = "unknown";
      if (change === "settled") head.settled = true;
      if (change === "human") fake.messages.get("thread")![0]!.updatedAt = iso(-1);
      if (change === "queue") override = name => name === "t3_queue" ? { items: [{}], nextCursor: null } : undefined;
      if (change === "watch") override = (name, args) => name !== "list_thread_pull_requests" ? undefined :
        args.cursor ? { pullRequests: [{ state: "closed", watching: true }], nextCursor: null } : { pullRequests: [{ watching: false }], nextCursor: "more" };
      return copy;
    };
    expect((await sweep()).kept).toBe(change === "settled" ? 0 : 1);
    expect(writes).toHaveLength(0);
  });
}
test("size, time and page bounds leave unrelated settlement working", async () => {
  fake.threads.push({ ...head, threadId: "ordinary", worktreePath: null });
  head.itemCount = 2001;
  let pages = 0;
  override = (name, args) => {
    if (name !== "t3_thread_read" || args.afterPosition === undefined) return;
    pages++;
    return { thread: head, recentRuns: [{ runId: "run", status: "completed" }], items: [{ itemId: "message", type: "tool", status: "completed", position: pages }], nextPosition: pages, hasMore: true };
  };
  expect((await sweep()).settled).toBe(1);
  expect(pages).toBe(0);
  head.itemCount = 21;
  expect((await sweep()).kept).toBe(1);
  expect(pages).toBe(20);
  override = () => new Promise(() => {});
  expect((await sweep(0, false, 10)).kept).toBe(1);
  expect(writes).toHaveLength(0);
});
test("trial owner protects a descendant during dry and real sweeps", async () => {
  rows.spinoffs[0]!.trial_leg = "b";
  Object.assign(rows.agents[0]!, { id: "fixture-b", ticket: "fixture-b" });
  rows.leases = [{ resource: "ticket:fixture-b", holder: "fixture-b", expired: true }];
  fake.threads.push({ ...head, threadId: "child", parentThreadId: "thread", worktreePath: null });
  expect(await sweep(0, true)).toMatchObject({ wouldSnooze: 1, kept: 1 });
  expect(await sweep()).toMatchObject({ snoozed: 1, settled: 0, kept: 1 });
});

for (const api of [false, true]) {
  for (const phase of ["parked", "blocked", "ready-for-gate", "merged"]) {
    test(`${api ? "API" : "store"} preserves ${phase} evidence, holds and continuation`, async () => {
      const file = join(home, phase + String(api) + ".sqlite");
      const db = openDb(file);
      try {
        const store = asStore(db);
        await store.q.insert(store.t.spinoff).values({ ticket_ref: "fixture", repo: "example", worktree: path, branch: "topic",
          mode: "interactive", status: ["merged", "ready-for-gate"].includes(phase) ? phase : "launched", brief: "evidence",
          verdict: phase === "blocked" ? "blocked" : null, request_at: iso(-3000), launcher: "t3", t3_thread_id: "thread", t3_run_id: "launch" });
        await registerAgent(store, { id: "fixture", worktree: path, branch: "topic", ticket: "fixture", launcher: "t3", sessionId: "thread", ttlS: 900, note: phase });
        await acquireLease(store, "worktree:" + path, "fixture", phase === "merged" ? -1 : 900);
        await store.q.insert(store.t.flakeHold).values({ machine: "other", reason: "held", set_by: "fixture", set_at: iso(-1) });
        const watches = [{ watching: false, state: "merged" }];
        override = name => name === "list_thread_pull_requests" ? { pullRequests: watches, nextCursor: null } : undefined;
        const snapshot = () => Promise.all([store.q.select().from(store.t.flakeHold), store.q.select().from(store.t.spinoff), store.q.select().from(store.t.agent), store.q.select().from(store.t.lease)]);
        const before = await snapshot();
        const token = "isolated-test-token-for-sweep-only";
        const serve = createObApi({ store: async () => store, token: () => ({ token, path: "/unused", reason: null, message: null }) });
        const transport: ApiTransport = async req => {
          const res = await serve(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body ? { body: req.body } : {}) }));
          return { status: res.status, body: await res.text() };
        };
        const run = (...args: string[]) => runCli(file, ["t3", "settle-sweep", ...args], api ? { api: { base: "http://fixture.local", token, transport } } : {});
        const dry = await run("--dry-run", "--json");
        expect([dry.code, dry.err]).toEqual([0, ""]);
        expect(JSON.parse(dry.out).wouldSnooze).toBe(1);
        expect(writes).toHaveLength(0);
        const real = await run("-q");
        expect([real.code, real.out.trim()]).toEqual([0, ""]);
        expect(writes).toHaveLength(1);
        expect((await run("--json")).code).toBe(0);
        expect(writes).toHaveLength(1);
        expect(await snapshot()).toEqual(before);
        expect(readdirSync(path)).toEqual([".git"]);
        expect(fake.queued.size).toBe(0);
        expect(head.settled).toBeFalse();
        expect(fake.interrupts).toEqual([]);
        await fake.seam.send({ threadId: "thread", mode: "queue", message: "continue", clientRequestId: "continuation" });
        expect(fake.sends[0]?.threadId).toBe("thread");
        expect(head.snoozed).toBeFalse();
        expect(watches).toEqual([{ watching: false, state: "merged" }]);
        if (phase === "parked") {
          wake();
          head.latestRunId = "continuation";
          // A distinct environment has no previous local attempt.
          fake.seam.external!.sweepEnvironment = async () => "another";
          override = name => name === "t3_thread_organize" ? {} : undefined;
          const failed = await run("--json");
          expect(failed.code).toBe(1);
          expect(JSON.parse(failed.out).failed).toBe(1);
        }
      } finally { db.close(); }
    });
  }
}

test("an existing manual snooze is never adopted even after a wake", async () => {
  Object.assign(head, { snoozed: true, snoozedUntil: iso(2100) });
  expect((await sweep()).kept).toBe(1);
  wake();
  expect((await sweep(9000)).kept).toBe(1);
  expect(writes).toHaveLength(0);
});
test("listed snooze is renewed and independently verified against the new deadline", async () => {
  await sweep();
  expect((await sweep(1800)).renewed).toBe(1);
  expect((await sweep(3600)).renewed).toBe(1);
  expect(head.snoozedUntil).toBe(iso(5700));
});
test("missing capability or stale recent run cannot authorize a snooze", async () => {
  const client = fake.seam.external!;
  const supported = client.sweepEnvironment;
  client.sweepEnvironment = async () => { throw Error("unsupported"); };
  expect((await sweep()).kept).toBe(1);
  client.sweepEnvironment = supported;
  override = name => name === "t3_thread_read" ? { thread: head, recentRuns: [{ runId: "old", status: "completed" }] } : undefined;
  expect((await sweep()).kept).toBe(1);
  expect(writes).toHaveLength(0);
});
test("an incomplete or stalled activity page cannot hide later input", async () => {
  for (const page of [
    { items: [], nextPosition: null, hasMore: false },
    { items: fake.messages.get("thread"), nextPosition: -1, hasMore: true },
    { items: fake.messages.get("thread"), nextPosition: 0 },
  ]) {
    override = (_, args) => args.afterPosition !== undefined ? { ...page, thread: head, recentRuns: [{ runId: "run", status: "completed" }] } : undefined;
    expect((await sweep()).kept).toBe(1);
  }
  expect(writes).toHaveLength(0);
});

test("approval appears on final activity page", async () => {
  let pages = 0;
  override = (name, args) => {
    if (name === "t3_thread_read" && args.afterPosition !== undefined
        && ++pages === 2) head.pendingRequestCount = 1;
  };
  await sweep();
  expect(writes).toHaveLength(0);
});

test("manual wake survives an earlier approval", async () => {
  Object.assign(head, {
    snoozed: true, snoozedUntil: iso(2100), pendingRequestCount: 1
  });
  await sweep();
  wake();
  head.pendingRequestCount = 0;
  await sweep(1800);
  expect(writes).toHaveLength(0);
});

test("kept parent protects builder", async () => {
  fake.threads.push({
    ...head, threadId: "parent", worktreePath: null, itemCount: 0
  });
  head.parentThreadId = "parent";
  fake.seam.queue = async () => ({ items: [], complete: false });
  await sweep();
  expect(writes).toHaveLength(0);
});

test("ordinary settlement resumes after expiry and release", async () => {
  await sweep();
  rows.spinoffs[0]!.status = "merged";
  rows.leases = [];
  expect((await sweep(1800)).settled).toBe(0);
  expect((await sweep(9000)).settled).toBe(1);
});

test("settled or archived tracked builders leave the report", async () => {
  await sweep();
  head.archived = true;
  expect((await sweep(1800)).rows).toEqual([]);
  head.archived = false;
  head.settled = true;
  expect((await sweep(1800)).rows).toEqual([]);
});

test("unsupported tools leave landed, released rows alone", async () => {
  fake.seam.external!.sweepEnvironment = async () => { throw Error("unsupported"); };
  rows.spinoffs[0]!.status = "merged";
  rows.leases = [];
  expect((await sweep()).settled).toBe(1);
});

test("a transient queue timeout still allows recovery after expiry", async () => {
  await sweep();
  override = name => name === "t3_queue" ? new Promise(() => {}) : undefined;
  expect((await sweep(1800, false, 50)).kept).toBe(1);
  override = () => undefined;
  await sweep(4000);
  expect((await sweep(5500)).snoozed).toBe(1);
});

test("expired leases do not retain failed builds", async () => {
  rows.spinoffs[0]!.status = "failed";
  for (const lease of rows.leases) lease.expired = true;
  expect((await sweep()).settled).toBe(1);
});

test("a running builder still reports its row rule", async () => {
  head.status = "running";
  expect((await sweep()).rows[0]!.rule).toBe("row");
});


test("manual snooze during refresh survives wake", async () => {
  refresh = async () => {
    Object.assign(head, { snoozed: true, snoozedUntil: iso(5000) });
    return structuredClone(rows);
  };
  await sweep();
  expect(writes).toHaveLength(0);
  refresh = async () => structuredClone(rows);
  wake();
  await sweep(1800);
  expect(writes).toHaveLength(0);
});

test("complete activity page control", async () => {
  const page = {
    items: fake.messages.get("thread"), nextPosition: 0, hasMore: false
  };
  override = (_, args) => args.afterPosition !== undefined
    ? { ...page, thread: head, recentRuns: [{ runId: "run", status: "completed" }] } : undefined;
  expect((await sweep()).snoozed).toBe(1);
});

test("a woken manual snooze does not retain a landed build", async () => {
  Object.assign(head, { snoozed: true, snoozedUntil: iso(2_000_000) });
  await sweep();
  wake();
  rows.spinoffs[0]!.status = "merged";
  rows.leases = [];
  expect((await sweep(9000)).settled).toBe(1);
});

test("an interval expiring during refresh gets a visible interval", async () => {
  await sweep();
  const o: Parameters<typeof settleSweep>[0] = { rows, seam: fake.seam, nowMs: start + 2_095_000, receiptRoot: root };
  o.refresh = async () => {
    o.nowMs = start + 2_101_000;
    wake();
    return structuredClone(rows);
  };
  await settleSweep(o);
  await sweep(2200);
  expect((await sweep(3800)).snoozed).toBe(1);
});

test("manual extension protects the next run", async () => {
  await sweep();
  head.snoozedUntil = iso(5000);
  await sweep(1800);
  head.latestRunId = "next";
  await sweep(5001);
  expect(writes).toHaveLength(1);
});

test("settling a parent preserves dry-run parity", async () => {
  fake.threads.push({
    ...head, threadId: "parent", worktreePath: null,
    itemCount: 0, latestRunId: "parent-run"
  });
  head.parentThreadId = "parent";
  const dry = await sweep(0, true);
  const real = await sweep();
  expect(dry.wouldSettle).toBe(1);
  expect(real.settled).toBe(1);
  expect(dry.wouldSnooze).toBe(1);
  expect(real.snoozed).toBe(dry.wouldSnooze);
});

test("stale listing keeps a concurrent renewal", async () => {
  await sweep();
  const list = fake.seam.list;
  fake.seam.list = async o => {
    const stale = structuredClone(await list(o));
    fake.seam.list = list;
    expect((await sweep(1800)).renewed).toBe(1);
    return stale;
  };
  await sweep(1800);
  expect((await sweep(3600)).renewed).toBe(1);
});

test("new run observed during automatic snooze eventually qualifies", async () => {
  await sweep();
  head.latestRunId = "next";
  expect((await sweep(1800)).kept).toBe(1);
  expect((await sweep(1950)).kept).toBe(1);
  expect((await sweep(2100)).kept).toBe(1);
  expect((await sweep(4199)).kept).toBe(1);
  expect((await sweep(4200)).snoozed).toBe(1);
});

test("overlapping expiry keeps the visible interval", async () => {
  await sweep();
  const list = fake.seam.list;
  const o: Parameters<typeof settleSweep>[0] = { rows, seam: fake.seam, refresh, nowMs: start + 2_095_000, receiptRoot: root };
  fake.seam.list = async q => {
    const stale = structuredClone(await list(q));
    fake.seam.list = list;
    o.nowMs = start + 2_101_000;
    expect((await sweep(2101)).kept).toBe(1);
    return stale;
  };
  await settleSweep(o);
  expect((await sweep(3800)).snoozed).toBe(1);
});

test("conflicting readback protects the next run", async () => {
  override = name => {
    if (name !== "t3_thread_organize") return;
    Object.assign(head, { snoozed: true, snoozedUntil: iso(5000) });
    return { sequence: 1 };
  };
  expect((await sweep()).failed).toBe(1);
  override = () => undefined;
  head.latestRunId = "next";
  expect((await sweep(5001)).kept).toBe(1);
  expect((await sweep(7099)).kept).toBe(1);
  expect(writes).toHaveLength(1);
  expect((await sweep(7100)).snoozed).toBe(1);
});

test.each([1200, 5000])("manual snooze until %i on a new run during readback survives wake", async deadline => {
  override = name => {
    if (name !== "t3_thread_organize") return;
    Object.assign(head, {
      latestRunId: "next", snoozed: true, snoozedUntil: iso(deadline)
    });
    return { sequence: 1 };
  };
  expect((await sweep()).failed).toBe(1);
  override = () => undefined;
  wake();
  expect((await sweep(600)).kept).toBe(1);
  expect((await sweep(7100)).kept).toBe(1);
  expect(writes).toHaveLength(1);
});

test("listed manual snooze survives a failed header read and wake", async () => {
  Object.assign(head, { snoozed: true, snoozedUntil: iso(5000) });
  override = name => {
    if (name === "t3_thread_read") throw Error("unavailable");
  };
  expect((await sweep()).kept).toBe(1);
  override = () => undefined;
  wake();
  expect((await sweep(1800)).kept).toBe(1);
  expect(writes).toHaveLength(0);
});

test("listed early wake survives failed header", async () => {
  await sweep();
  wake();
  override = name => {
    if (name === "t3_thread_read") throw Error("unavailable");
  };
  expect((await sweep(1800)).kept).toBe(1);
  override = () => undefined;
  await sweep(3600);
  await sweep(5400);
  expect(writes).toHaveLength(1);
});

test("malformed human timestamp keeps builder", async () => {
  Object.assign(fake.messages.get("thread")![0]!, {
    updatedAt: [iso(-1801)]
  });
  expect((await sweep()).kept).toBe(1);
  expect(writes).toHaveLength(0);
});

test("manual snooze without deadline survives wake", async () => {
  Object.assign(head, { snoozed: true, snoozedUntil: null });
  expect((await sweep()).kept).toBe(1);
  wake();
  await sweep(1800);
  expect(writes).toHaveLength(0);
});

test.each(["available", "unavailable", "malformed"])("listed wake survives capability outage, environment %s", async lookup => {
  await sweep();
  wake();
  const client = fake.seam.external!;
  const supported = client.sweepEnvironment;
  const call = client.callTool;
  if (lookup === "unavailable") client.callTool = async () => { throw Error("environment unavailable"); };
  if (lookup === "malformed") client.callTool = async <T>() => ({} as T);
  client.sweepEnvironment = async () => { throw Error("unsupported"); };
  expect((await sweep(1800)).kept).toBe(1);
  client.callTool = call;
  client.sweepEnvironment = supported;
  await sweep(3600);
  await sweep(5400);
  expect(writes).toHaveLength(1);
});

test("observed manual deadline change prevents renewal", async () => {
  await sweep();
  head.snoozedUntil = iso(5000);
  const list = fake.seam.list;
  fake.seam.list = async o => {
    const result = structuredClone(await list(o));
    head.snoozedUntil = iso(2100);
    return result;
  };
  expect((await sweep(1800)).kept).toBe(1);
  expect(writes).toHaveLength(1);
});

test("lost manual suppression receipt survives wake", async () => {
  Object.assign(head, { snoozed: true, snoozedUntil: iso(5000) });
  expect((await sweep()).kept).toBe(1);
  const dir = join(root, readdirSync(root)[0]!);
  rmSync(join(dir, readdirSync(dir).find(f => f.endsWith(".json"))!));
  wake();
  expect((await sweep(1800)).kept).toBe(1);
  expect(writes).toHaveLength(0);
});

test("listed early wake survives pagination crossing expiry", async () => {
  await sweep();
  wake();
  const list = fake.seam.list;
  const o: Parameters<typeof settleSweep>[0] = {
    rows, seam: fake.seam, refresh,
    nowMs: start + 2_095_000, receiptRoot: root
  };
  fake.seam.list = async args => {
    if (args.cursor === undefined) return { ...await list(args), nextCursor: 1, total: 2 };
    fake.seam.list = list;
    o.nowMs = start + 2_101_000;
    return { projectId: "proj-0", total: 2, nextCursor: null,
      threads: [{ ...head, threadId: "other", title: "team · muse", parentThreadId: null }] };
  };
  await settleSweep(o);
  await sweep(3800);
  expect(writes).toHaveLength(1);
});

test("natural expiry before second listing page", async () => {
  await sweep();
  const list = fake.seam.list;
  const o: Parameters<typeof settleSweep>[0] = {
    rows, seam: fake.seam, refresh,
    nowMs: start + 2_095_000, receiptRoot: root
  };
  fake.seam.list = async args => {
    if (args.cursor === undefined) {
      o.nowMs = start + 2_101_000;
      wake();
      return {
        projectId: "proj-0", total: 2, nextCursor: 1,
        threads: [{ ...head, threadId: "other", title: "team · muse", parentThreadId: null }]
      };
    }
    fake.seam.list = list;
    return list(args);
  };
  await settleSweep(o);
  expect((await sweep(3800)).snoozed).toBe(1);
});

test("hidden suppressed parent protects child until expiry", async () => {
  await sweep();
  override = name => name === "list_thread_pull_requests"
    ? { pullRequests: [{ watching: true }], nextCursor: null }
    : undefined;
  expect((await sweep(600)).kept).toBe(1);
  rows.spinoffs[0]!.status = "merged";
  rows.leases = [];
  fake.threads.push({
    ...head, threadId: "child", parentThreadId: "thread",
    worktreePath: null, itemCount: 0,
    snoozed: false, snoozedUntil: null
  });
  const list = fake.seam.list;
  fake.seam.list = async args => {
    const page = await list(args);
    return { ...page, threads: page.threads.filter(t => t.threadId !== "thread") };
  };
  const result = await sweep(1200);
  expect(head.snoozed).toBeTrue();
  expect(result.settled).toBe(0);
});

test("natural expiry while listing request is in flight", async () => {
  await sweep();
  const list = fake.seam.list;
  const o: Parameters<typeof settleSweep>[0] = {
    rows, seam: fake.seam, refresh,
    nowMs: start + 2_095_000, receiptRoot: root
  };
  fake.seam.list = async args => {
    o.nowMs = start + 2_101_000;
    wake();
    fake.seam.list = list;
    return list(args);
  };
  await settleSweep(o);
  expect((await sweep(3800)).snoozed).toBe(1);
});

test("unsafe receipt directory protects active snooze", async () => {
  expect((await sweep()).snoozed).toBe(1);
  rows.spinoffs[0]!.status = "merged";
  rows.leases = [];
  chmodSync(join(root, readdirSync(root)[0]!), 0o755);
  expect(head.snoozed).toBeTrue();
  expect((await sweep(1800)).settled).toBe(0);
});

test("synchronous refresh exhausting the pass budget prevents writes", async () => {
  refresh = async () => {
    Bun.sleepSync(100);
    return structuredClone(rows);
  };
  const result = await sweep(0, false, 50);
  expect(writes).toHaveLength(0);
  expect(result.kept).toBe(1);
  expect(result.failed).toBe(0);
});

test("activity page budget includes ancestors", async () => {
  fake.threads.push({
    ...head, threadId: "parent", worktreePath: null,
    latestRunId: "parent-run", itemCount: 1
  });
  head.parentThreadId = "parent";
  const item = fake.messages.get("thread")![0]!;
  fake.messages.set("parent", [{ ...item, itemId: "parent-item" }]);
  head.itemCount = 2000;
  fake.messages.set("thread", Array.from({ length: 2000 }, (_, position) => ({
    ...item, position, itemId: String(position)
  })));
  const result = await sweep();
  expect(writes).toHaveLength(0);
  expect(result.kept).toBe(1);
  expect(result.failed).toBe(0);
});

test.each([false, true])("listed manual snooze without run survives wake, header unavailable %s", async unavailable => {
  Object.assign(head, { snoozed: true, snoozedUntil: iso(5000) });
  const list = fake.seam.list;
  fake.seam.list = async args => {
    const page = structuredClone(await list(args));
    fake.seam.list = list;
    page.threads[0]!.latestRunId = null;
    wake();
    return page;
  };
  if (unavailable) override = name => { if (name === "t3_thread_read") throw Error("unavailable"); };
  expect((await sweep()).kept).toBe(1);
  if (unavailable) {
    override = name => name === "t3_thread_read" ? { thread: { ...head, latestRunId: "stale" }, recentRuns: [{ runId: "run", status: "completed" }] } : undefined;
    expect((await sweep(1800)).kept).toBe(1);
  }
  override = () => undefined;
  expect((await sweep(8000)).kept).toBe(1);
  expect(writes).toHaveLength(0);
});

test("manual running snooze does not suppress a later run", async () => {
  await sweep();
  fake.seam.list = async () => ({
    threads: [], projectId: "proj-0", total: 0, nextCursor: null
  });
  Object.assign(head, {
    status: "running", activeRunId: "run",
    snoozed: true, snoozedUntil: iso(5000)
  });
  expect((await sweep(600)).kept).toBe(1);
  wake();
  Object.assign(head, {
    status: "completed", activeRunId: null, latestRunId: "next"
  });
  expect((await sweep(8000)).snoozed).toBe(1);
});

test("duplicate page records early wake", async () => {
  await sweep();
  const list = fake.seam.list;
  fake.seam.list = async args => {
    const page = structuredClone(await list(args));
    if (args.cursor === undefined) {
      wake();
      return { ...page, nextCursor: 1 };
    }
    fake.seam.list = list;
    return page;
  };
  override = name => {
    if (name === "t3_thread_read") throw Error("unavailable");
  };
  await sweep(1800);
  override = () => undefined;
  await sweep(3600);
  await sweep(5400);
  expect(writes).toHaveLength(1);
});

test("hidden manual override survives missing parent", async () => {
  await sweep();
  fake.seam.list = async () => ({
    threads: [], projectId: "proj-0", total: 0, nextCursor: null
  });
  Object.assign(head, {
    latestRunId: "next", snoozed: true,
    snoozedUntil: iso(5000), parentThreadId: undefined
  });
  expect((await sweep(600)).kept).toBe(1);
  wake();
  head.parentThreadId = null;
  await sweep(8000);
  expect(writes).toHaveLength(1);
});

test("early wake survives failed listing pagination", async () => {
  await sweep();
  wake();
  const list = fake.seam.list;
  fake.seam.list = async args => {
    if (args.cursor !== undefined) throw Error("listing unavailable");
    return { ...await list(args), nextCursor: 1, total: 2 };
  };
  await expect(sweep(1800)).rejects.toThrow("listing unavailable");
  fake.seam.list = list;
  await sweep(3600);
  await sweep(5400);
  expect(writes).toHaveLength(1);
});

test.each([{ pinned: true }, { title: "team · muse" }, { status: "running" }, { pendingRequestCount: 1 }])("duplicate listing protects %j", async patch => {
  const list = fake.seam.list;
  fake.seam.list = async args => {
    const page = structuredClone(await list(args));
    if (args.cursor === undefined) return { ...page, nextCursor: 1 };
    Object.assign(page.threads[0]!, patch);
    return page;
  };
  await sweep();
  expect(writes).toHaveLength(0);
});

test("archived header preserves observed early wake", async () => {
  await sweep();
  wake();
  head.archived = true;
  await sweep(1800);
  head.archived = false;
  await sweep(3600);
  await sweep(5400);
  expect(writes).toHaveLength(1);
});
