


import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "bun:test";
import { addProject, freshDbPath, runCli, type CliResult } from "../../../apps/cli/test/helpers.ts";
import { FAKE_EFFORT_OPTIONS, installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { run as runOb } from "../../../apps/cli/src/cli.ts";
import { __setT3Seam, storeAgentRegistry, t3Seam, worktreeRepoOf } from "../../../apps/cli/src/t3/dispatch.ts";
import { t3BaseUrl, T3Error, T3_BASE_URL_ENV } from "../../../apps/cli/src/t3/client.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import { teamHandoffTarget, type TeamRole } from "../../../apps/cli/src/team.ts";
import { DECISION_ROLE_GUIDANCE } from "../../../apps/cli/src/role-guidance.ts";
import { roleRunRequestId, startRoleRun, storeRoleBackend } from "../../../apps/cli/src/commands/role.ts";
import { openRoleRuns, runPlace, updateRoleRun, type RoleRun } from "../../../apps/cli/src/role-run.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseStatus } from "../../cli-coord/src/lease.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";

/** The checkout a role run opens in: the cwd's repo, as `ob role start` resolves it. */
const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const OTHER_HOST = "http://other-machine.test:3773";

let fake: FakeT3Install | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});

interface Harness {
  run(args: string[]): Promise<CliResult>;
  /** Two invocations at once, with their output captured together. */
  runTwo(a: string[], b: string[]): Promise<{ codes: number[]; out: string; err: string }>;
  store: Store;
}

/** A local harness: a fresh SQLite store with team `t`. */
async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = {
    run: (args) => runCli(dbPath, args),
    runTwo: (a, b) => together(dbPath, a, b, {}),
    store: sqliteStoreFor(db),
  };
  expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
  return h;
}

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

/** An API harness: the CLI's own requests through the real server on a real Postgres store, with team `t`. */
async function withApi(fn: (h: Harness) => Promise<void>, { failBrief = false } = {}): Promise<void> {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const obApi = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
  });
  const transport: ApiTransport = async (req) => {
    if (failBrief && new URL(req.url).pathname.endsWith("/teams/t/brief")) {
      return { status: 500, body: JSON.stringify({ error: { code: "offline", message: "offline" } }) };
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
  const h: Harness = {
    run: (args) => runCli(freshDbPath(), args, deps),
    runTwo: (a, b) => together(freshDbPath(), a, b, deps),
    store,
  };
  try {
    expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
    await fn(h);
  } finally {
    await store.close?.();
  }
}

/**
 * Run two `ob` invocations concurrently in this process, capturing their combined output once (as runCli does for one).
 * Their SQLite handles open with busy_timeout 0, so a contended BEGIN IMMEDIATE comes back BUSY and the store's async
 * retry waits it out: the default 5s blocks the one thread both handles share, so the holder could never commit.
 */
async function together(dbPath: string, a: string[], b: string[], deps: Parameters<typeof runOb>[1]): Promise<{ codes: number[]; out: string; err: string }> {
  const prevDb = process.env.OMNISLASH_DB;
  process.env.OMNISLASH_DB = dbPath;
  const origLog = console.log;
  const origErr = process.stderr.write.bind(process.stderr);
  const origExec = Database.prototype.exec;
  Database.prototype.exec = function (this: Database, sql: string, ...rest: never[]) {
    return origExec.call(this, sql.replace("busy_timeout = 5000", "busy_timeout = 0"), ...rest);
  } as typeof origExec;
  let out = "";
  let err = "";
  console.log = (...x: unknown[]) => {
    out += x.join(" ") + "\n";
  };
  (process.stderr.write as unknown) = (chunk: string) => {
    err += chunk;
    return true;
  };
  try {
    const codes = await Promise.all([runOb(a, deps), runOb(b, deps)]);
    return { codes, out, err };
  } finally {
    console.log = origLog;
    Database.prototype.exec = origExec;
    (process.stderr.write as unknown) = origErr;
    if (prevDb === undefined) delete process.env.OMNISLASH_DB;
    else process.env.OMNISLASH_DB = prevDb;
  }
}

function t3(): FakeT3Install {
  fake = installFakeT3([REPO]);
  return fake;
}

async function withHost<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env[T3_BASE_URL_ENV];
  process.env[T3_BASE_URL_ENV] = host;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[T3_BASE_URL_ENV];
    else process.env[T3_BASE_URL_ENV] = prev;
  }
}

async function runs(store: Store): Promise<RoleRun[]> {
  const t = store.t.roleRun;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleRun[];
}

/** Set a run's recorded machine, as another machine's start (or an older build, with null) would have left it. */
async function setMachine(store: Store, id: number, machine: string | null): Promise<void> {
  const t = store.t.roleRun;
  await store.q.update(t).set({ machine }).where(eq(t.id, id));
}

async function leaseHolder(store: Store, resource: string): Promise<string | null> {
  return (await leaseStatus(store)).find((l) => l.resource === resource)?.holder ?? null;
}


/** OS-82: a live thread `seat-1` in the fake T3, bound as the role's seat the way `ob t3 architect --thread` binds it. */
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

const decisionRoles = ["architect", "sentinel"] as const;
const guidanceHashes = {
  architect: "b7745c9121f5657935153d38b63d27dd54915928afe8f424db0d208295129065",
  sentinel: "7eca9aaac4b9002a1fdb4ec70a922950aa1fe3587c084fc0e37373baf8d0127c",
};

function expectSeed(message: string | undefined, role: TeamRole, brief: string): void {
  if (message === undefined) throw new Error(`missing ${role} seed`);
  const prefix = `/ob-${role}\n\n`;
  if (role === "muse") {
    expect(message).toBe(prefix + brief);
    return;
  }
  const suffix = `\n\n${brief}`;
  expect(message.startsWith(prefix)).toBe(true);
  expect(message.endsWith(suffix)).toBe(true);
  const guidance = message.slice(prefix.length, -suffix.length);
  expect(guidance).not.toMatch(/\r|\n$/);
  expect(createHash("sha256").update(guidance, "utf8").digest("hex")).toBe(guidanceHashes[role]);
}

const CASES: Array<[string, (h: Harness) => Promise<void>]> = [
  [
    "only fresh architect and sentinel launches put decision guidance before the brief",
    async h => {
      const f = t3();
      for (const role of [...decisionRoles, "muse"] as const) {
        const start = ["role", "start", "t", role];
        const inbox = "check the release";
        if (role !== "muse") expect((await h.run(["send", "t", role, inbox, "--no-deliver", "--from", "tester"])).code).toBe(0);
        const standalone = await h.run(["role", "brief", "t", role]);
        expect(standalone.code).toBe(0);
        const brief = standalone.out.replace(/\n$/, "");
        expect(brief.startsWith(`# Brief for t ${role}\n\n`)).toBe(true);
        expect(brief).toContain(`you are the ${role}`);
        expect(brief).toContain(`Load /ob-${role}.`);
        if (role !== "muse") expect(brief).toContain(inbox);
        expect(brief).not.toContain("TERMS AND SPECIAL CASES");
        expect((await h.run(start)).code).toBe(0);
        expectSeed(f.launches.at(-1)!.message, role, brief);
        expect((await h.run(start)).code).toBe(0);
      }
      expect(f.launches).toHaveLength(3);
      expect(f.sends).toEqual([]);
      expect(f.pinned).toHaveLength(3);
    },
  ],
  [
    "team preview is read-only for local, grouped, foreign and legacy role seats",
    async h => {
      const f = t3();
      await bindSeat(h.store, f, "muse");
      const start = ["role", "start", "t", "sentinel"];
      expect((await h.run(start)).code).toBe(0);
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      f.threads[1]!.group = null;
      f.threads[1]!.status = "idle";
      f.threads[1]!.activeRunId = null;
      const show = ["t3", "team", "show", "t"];
      const before = await h.run([...show, "--json"]);
      const saved = await runs(h.store);
      const preview = [...show, "--preview-groups"];
      const result = await h.run([...preview, "--json"]);
      const { group_preview, ...plain } = JSON.parse(result.out);
      expect(plain).toEqual(JSON.parse(before.out));
      expect(group_preview.group).toEqual(f.groups[0]!.group);
      expect(group_preview.threads).toEqual([
        { source: "sentinel", thread_id: "t3-2", eligible: true, reason: null },
        { source: "architect", thread_id: "t3-3", eligible: false, reason: "already grouped" },
        { source: "muse", thread_id: "seat-1", eligible: false, reason: "unverified" },
      ]);
      expect((await h.run(preview)).out).toContain("sentinel  t3-2  eligible");
      delete f.threads[1]!.group;
      expect((await h.run(preview)).out).toContain("sentinel  t3-2  eligible");
      f.seam.supportsGrouping = async () => false;
      expect((await h.run(preview)).out).toContain("sentinel  t3-2  unknown");
      const foreign = await withHost(OTHER_HOST, () => h.run(preview));
      expect(foreign.out).toContain("t3-2  other host");
      expect(await runs(h.store)).toEqual(saved);
      expect(f.groups).toHaveLength(2);
      expect(f.sends).toEqual([]);
      expect(f.launches).toHaveLength(2);
      expect(f.threads[1]!.group).toBeUndefined();
      expect(await h.run([...show, "--json"])).toEqual(before);
      const apply = ["t3", "team", "group-open", "t"];
      f.seam.supportsGrouping = async () => true;
      expect((await withHost(OTHER_HOST, () => h.run(apply))).out).toContain("skipped: other host");
      const group = f.seam.group!;
      let attempts = 0;
      f.seam.group = async () => { attempts++; throw new Error("conflict"); };
      expect((await h.run(apply)).out).toContain("placement unconfirmed");
      expect(attempts).toBe(1);
      f.seam.group = group;
      const applied = JSON.parse((await h.run([...apply, "--json"])).out).group_open;
      expect(applied.threads.map((r: { placed: boolean }) => r.placed)).toEqual([true, false, false]);
      expect((await h.run(apply)).out).toContain("sentinel  t3-2  skipped: already grouped");
      expect(await runs(h.store)).toEqual(saved);
      expect(f.groups).toHaveLength(3);
      expect(f.launches).toHaveLength(2);
      expect(f.sends).toEqual([]);
    },
  ],
  [
    "all roles share one group, including adoption and a retry after a lost group response",
    async h => {
      const f = t3();
      await h.run(["t3", "team", "edit", "t", "--display-name", "Team", "--icon", "🌱"]);
      const group = f.seam.group!;
      f.seam.group = async (id, g) => {
        await group(id, g);
        throw new T3Error("refused", "private refusal details");
      };
      const start = ["role", "start", "t", "architect"];
      const first = await h.run(start);
      expect(first.code).toBe(0);
      expect(first.err).toContain("team grouping");
      expect(first.err).not.toContain("private refusal");
      f.seam.group = group;
      expect((await h.run(start)).code).toBe(0);
      expect(f.groups).toHaveLength(1);
      f.threads.push({ ...f.threads[0]!, group: null, threadId: "explicit" });
      expect((await h.run(["t3", "muse", "t", "--thread", "explicit"])).code).toBe(0);
      const sentinel = ["role", "start", "t", "sentinel"];
      f.seam.group = async () => { throw new T3Error("timeout", "lost"); };
      expect((await h.run(sentinel)).err).toContain("timed out");
      f.seam.group = group;
      delete f.threads[2]!.group;
      f.seam.supportsGrouping = async () => false;
      const incomplete = await h.run(sentinel);
      expect(incomplete.code).toBe(0);
      expect(incomplete.err).toContain("team grouping unsupported");
      expect(f.groups).toHaveLength(2);
      f.seam.supportsGrouping = async () => true;
      expect((await h.run(sentinel)).code).toBe(0);
      expect(f.groups.map(x => x.threadId)).toEqual(["t3-1", "explicit", "t3-3"]);
      expect(new Set(f.groups.map(x => x.group.id)).size).toBe(1);
      expect(f.groups[0]!.group).toMatchObject({ name: "Team", icon: { kind: "emoji", emoji: "🌱" } });
      expect(f.launches).toHaveLength(2);
      expect(f.pinned).toEqual(["t3-1", "explicit", "t3-3"]);
    },
  ],
  ...decisionRoles.map((role): [string, (h: Harness) => Promise<void>] => [
    `${role} context end saves note and steps for concurrent manual starts`,
    async h => {
      const f = t3();
      expect((await addProject(h.run, "rotation", "--kind", "side", "--team", "t")).code).toBe(0);
      const start = ["role", "start", "t", role];
      expect((await h.run(start)).code).toBe(0);
      expect((await h.run(["role", "note", "t", role, "--body", "handover text"])).code).toBe(0);
      expect((await h.run(["role", "next", "t", role, "add", "finish this"])).code).toBe(0);
      const result = await h.run(["role", "end", "t", role, "--reason", "context", "--json"]);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.out)).toMatchObject({ run: { id: 1, end_reason: "context" } });
      expect(f.launches).toHaveLength(1);
      expect(await openRoleRuns(h.store, "t")).toEqual([]);
      const standalone = await h.run(["role", "brief", "t", role, "--peek"]);
      expect(standalone.code).toBe(0);
      const brief = standalone.out.replace(/\n$/, "");
      expect(brief).toContain("## Note from the last run\nhandover text");
      expect(brief).toContain("finish this");
      expect((await h.runTwo(start, start)).codes).toEqual([0, 0]);
      expect(f.groups.map(x => x.threadId)).toEqual(["t3-1", "t3-2"]);
      expectSeed(f.launches[1]!.message, role, brief);
      expect(f.launches).toHaveLength(2);
      expect((await openRoleRuns(h.store, "t"))[0]!.id).toBe(2);
      expect((await h.run(["role", "end", "t", role])).code).toBe(0);
      expect(f.launches).toHaveLength(2);
    },
  ]),
  [
    "an empty team ends without launching a context successor",
    async h => {
      const f = t3();
      await h.run(["role", "start", "t", "architect"]);
      const result = await h.run(["role", "end", "t", "architect", "--reason", "context"]);
      expect(result.code).toBe(0);
      expect(f.launches).toHaveLength(1);
    },
  ],
  [
    "with no open run, start opens a run even when the bound agent row's thread is live, and points the row at the run",
    async (h) => {
      const f = t3();
      await bindSeat(h.store, f);
      const res = await h.run(["role", "start", "t", "architect"]);
      expect(res.err).toBe("");
      expect(res.code).toBe(0);
      expect(res.out.trim()).toBe("t architect: run 1 opened, thread t3-2 (pinned)");
      expect(f.launches).toHaveLength(1);
      expect(f.pinned).toEqual(["t3-2"]);
      expect((await runs(h.store)).map((r) => r.thread_id)).toEqual(["t3-2"]);
      expect((await storeAgentRegistry(h.store).read("architect-t"))?.session_id).toBe("t3-2");
      expect(JSON.parse((await h.run(["role", "start", "t", "architect", "--json"])).out)).toMatchObject({ run: { id: 1 }, thread_id: "t3-2", created: false });
    },
  ],
  [
    "OS-82: a settled seat thread launches once and moves the seat to the new thread, as before",
    async (h) => {
      const f = t3();
      await bindSeat(h.store, f);
      f.threads.find((t) => t.threadId === "seat-1")!.settled = true;
      const res = await h.run(["role", "start", "t", "architect"]);
      expect(res.code).toBe(0);
      expect(res.out).toContain("run 1 opened, thread t3-2");
      expect(f.launches).toHaveLength(1);
      expect((await storeAgentRegistry(h.store).read("architect-t"))?.session_id).toBe("t3-2");
    },
  ],
  [
    "start twice launches once and prints the same thread id both times",
    async (h) => {
      const f = t3();
      const first = await h.run(["role", "start", "t", "architect", "-q"]);
      expect(first.code).toBe(0);
      const second = await h.run(["role", "start", "t", "architect", "-q"]);
      expect(second.code).toBe(0);
      expect(f.launches).toHaveLength(1);
      expect(second.out.trim()).toBe(first.out.trim());
      expect(first.out.trim()).toBe("t3-1");
      expect((await h.run(["role", "start", "t", "architect"])).out).toContain("run 1 is open, thread t3-1; nothing launched");
    },
  ],
  [
    "two starts at once launch once, and the second reports the first run",
    async (h) => {
      const f = t3();
      const both = await h.runTwo(["role", "start", "t", "architect"], ["role", "start", "t", "architect"]);
      expect(f.launches).toHaveLength(1);
      expect(both.codes).toContain(0);

      const open = await openRoleRuns(h.store, "t", "architect");
      expect(open).toHaveLength(1);
      const id = open[0]!.id;
      expect(both.out).toContain(`run ${id} opened, thread t3-1`);

      const reported = both.out.includes(`run ${id} is open, thread t3-1`) || both.err.includes(`run ${id} for t architect has no thread yet`);
      expect(reported).toBe(true);
    },
  ],
  [
    "a thread missing on a first read keeps the run: role start refuses with the role end hint and launches nothing",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      f.threads.splice(0);
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code).toBe(1);
      expect(again.err).toContain("run 1 for t architect has a missing thread t3-1 (first seen ");
      expect(again.err).toContain("`ob role end t architect`");
      expect(f.launches).toHaveLength(1);
      const [run] = await runs(h.store);
      expect(run).toMatchObject({ id: 1, ended_at: null });
      expect(run!.missing_since).not.toBeNull();
      const status = await h.run(["role", "status", "t"]);
      expect(status.out).toContain(`thread t3-1 gone, missing since ${run!.missing_since}`);
    },
  ],
  [
    "ob t3 <role> <team> refuses the same way on a first miss and opens no second run",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      f.threads.splice(0);
      const again = await h.run(["t3", "architect", "t"]);
      expect(again.code).toBe(1);
      expect(again.err).toContain("has a missing thread t3-1");
      expect(again.err).toContain("`ob role end t architect`");
      expect(f.launches).toHaveLength(1);
      expect((await runs(h.store)).map((r) => [r.id, r.ended_at])).toEqual([[1, null]]);
    },
  ],
  [
    "a thread that is live again clears missing_since and the run is reused",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      const t = h.store.t.roleRun;
      await h.store.q.update(t).set({ missing_since: new Date().toISOString() }).where(eq(t.id, 1));
      expect((await h.run(["role", "status", "t"])).code).toBe(0);
      expect((await runs(h.store))[0]).toMatchObject({ missing_since: null });
      await h.store.q.update(t).set({ missing_since: new Date().toISOString() }).where(eq(t.id, 1));
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code, again.err).toBe(0);
      expect(again.out).toContain("run 1 is open, thread t3-1");
      expect(f.launches).toHaveLength(1);
      expect((await runs(h.store))[0]).toMatchObject({ id: 1, ended_at: null, missing_since: null });
    },
  ],
  [
    "a thread missing 10 minutes after its first miss ends the run as gone and role start launches a new one",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      f.threads.splice(0);
      const t = h.store.t.roleRun;
      await h.store.q.update(t).set({ missing_since: new Date(Date.now() - 10 * 60_000).toISOString() }).where(eq(t.id, 1));
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code, again.err).toBe(0);
      expect(again.out).toContain("run 1 ended (gone)");
      expect(again.out).toContain("run 2 opened");
      expect(f.launches).toHaveLength(2);
    },
  ],
  [
    "a settled thread ends the old run as gone, re-takes the lease and launches a new one",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect(await leaseHolder(h.store, "role:t:architect")).toBe("role-run-1");
      f.threads.find((t) => t.threadId === "t3-1")!.settled = true;
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code).toBe(0);
      expect(again.out).toContain("run 1 ended (gone)");
      expect(again.out).toContain("run 2 opened, thread t3-2");
      expect(f.launches).toHaveLength(2);
      const [old, fresh] = await runs(h.store);
      expect(old).toMatchObject({ id: 1, end_reason: "gone", thread_id: "t3-1" });
      expect(old!.ended_at).not.toBeNull();
      expect(fresh).toMatchObject({ id: 2, end_reason: null, ended_at: null, thread_id: "t3-2" });
      expect(await leaseHolder(h.store, "role:t:architect")).toBe("role-run-2");
    },
  ],
  [
    "the launch names claude-opus-5-5, sends no options, opens at the root and pins the thread",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "sentinel"])).code).toBe(0);
      const launch = f.launches[0]!;
      expect(launch.modelSelection).toEqual({ instanceId: "claudeAgent", model: "claude-opus-5-5" });
      expect("options" in launch.modelSelection).toBe(false);
      expect(launch.workspaceStrategy).toEqual({ type: "root" });

      expect(launch.message).toContain("## Note from the last run");
      expect(f.pinned).toEqual(["t3-1"]);
      expect(f.autoSettleOff).toEqual(["t3-1"]);
    },
  ],
  [
    "a T3 project with no default model still opens on claude-opus-5-5",
    async (h) => {
      const f = t3();
      const seam = await t3Seam();
      const restore = __setT3Seam({ ...seam, projects: async () => (await seam.projects()).map((p) => ({ ...p, defaultModelSelection: null })) });
      try {
        expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      } finally {
        restore();
      }
      expect(f.launches[0]!.modelSelection).toEqual({ instanceId: "claudeAgent", model: "claude-opus-5-5" });
    },
  ],
  [
    "end sets ended_at, settles the thread and releases the lease",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect((await h.run(["lease", "status"])).out).toContain("role:t:architect");
      const ended = await h.run(["role", "end", "t", "architect"]);
      expect(ended.code).toBe(0);
      expect(ended.out).toContain("run 1 ended (manual), thread t3-1 settled; lease role:t:architect released");
      const [r] = await runs(h.store);
      expect(r!.ended_at).not.toBeNull();
      expect(r!.end_reason).toBe("manual");
      expect(f.threads[0]!.settled).toBe(true);
      expect((await h.run(["lease", "status"])).out).not.toContain("role:t:architect");
      expect((await h.run(["role", "end", "t", "architect"])).err).toContain("t architect has no open run");
    },
  ],
  [
    "after start, a handoff for the team resolves to the sentinel run's thread",
    async (h) => {
      t3();
      expect((await h.run(["role", "start", "t", "sentinel"])).code).toBe(0);
      const registry = storeAgentRegistry(h.store);
      const route = await teamHandoffTarget({ ticket: "X-1", projectOf: async () => "p", teamOf: async () => "t" });
      expect(route.kind).toBe("team");
      if (route.kind !== "team") return;
      expect(route.target.agentId).toBe("sentinel-t");
      expect((await registry.read(route.target.agentId))?.session_id).toBe("t3-1");
    },
  ],
  [
    "a run opened on another machine's T3 makes status and end refuse by name and stays open",
    async (h) => {
      t3();
      expect((await withHost(OTHER_HOST, () => h.run(["role", "start", "t", "muse"]))).code).toBe(0);
      const refusal = `run 1 was opened on ${hostname()} (T3 ${OTHER_HOST}); this machine is ${hostname()} (T3 ${t3BaseUrl()})`;
      const status = await h.run(["role", "status", "t", "muse"]);
      expect(status.code).toBe(1);
      expect(status.err).toContain(refusal);
      const end = await h.run(["role", "end", "t", "muse"]);
      expect(end.code).toBe(1);
      expect(end.err).toContain(refusal);
      const start = await h.run(["role", "start", "t", "muse"]);
      expect(start.code).toBe(1);
      expect(start.err).toContain(refusal);
      expect((await openRoleRuns(h.store, "t", "muse")).map((r) => r.id)).toEqual([1]);
      expect(fake!.launches).toHaveLength(1);
    },
  ],
  [
    "a run on another machine with the same loopback T3 is not ended as gone: start, status and end refuse by name",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "muse"])).code).toBe(0);
      await setMachine(h.store, 1, "other-laptop");

      f.threads.splice(0);
      const refusal = `run 1 was opened on other-laptop (T3 ${t3BaseUrl()}); this machine is ${hostname()}`;
      for (const args of [["role", "start", "t", "muse"], ["role", "status", "t", "muse"], ["role", "end", "t", "muse"]]) {
        const res = await h.run(args);
        expect(res.code).toBe(1);
        expect(res.err).toContain(refusal);
      }
      expect((await openRoleRuns(h.store, "t", "muse")).map((r) => r.id)).toEqual([1]);
      expect(f.launches).toHaveLength(1);
    },
  ],
  [
    "a run records this machine, and one with no machine recorded gets it when its thread is live here",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect((await runs(h.store))[0]!.machine).toBe(hostname());
      await setMachine(h.store, 1, null);
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code).toBe(0);
      expect(f.launches).toHaveLength(1);
      expect((await runs(h.store))[0]).toMatchObject({ id: 1, ended_at: null, machine: hostname() });
    },
  ],
  [
    "a run with no machine recorded whose thread this T3 does not know is kept open, and a person can still end it",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      await setMachine(h.store, 1, null);
      f.threads.splice(0);
      const start = await h.run(["role", "start", "t", "architect"]);
      expect(start.code).toBe(1);
      expect(start.err).toContain("run 1 has no machine recorded");
      const status = await h.run(["role", "status", "t", "--json"]);
      expect(status.out).toContain('"thread": "other-host"');
      expect(f.launches).toHaveLength(1);
      expect((await openRoleRuns(h.store, "t")).map((r) => r.id)).toEqual([1]);
      expect((await h.run(["role", "end", "t", "architect"])).code).toBe(0);
      expect((await runs(h.store))[0]).toMatchObject({ end_reason: "manual" });
    },
  ],
  [
    "adopting a thread refuses while the open run has no machine recorded and this T3 does not know its thread",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      await setMachine(h.store, 1, null);

      f.threads.splice(0, 1, { ...f.threads[0]!, threadId: "t3-9" });
      const res = await h.run(["t3", "architect", "t", "--thread", "t3-9"]);
      expect(res.code).toBe(1);
      expect(res.err).toContain("run 1 has no machine recorded");
      expect((await openRoleRuns(h.store, "t")).map((r) => r.id)).toEqual([1]);
    },
  ],
  [
    "a run ended as gone because its thread was settled has that thread unpinned",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      f.threads[0]!.settled = true;
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect(f.launches).toHaveLength(2);
      expect(f.unpinned).toEqual(["t3-1"]);
      expect((await runs(h.store))[0]).toMatchObject({ id: 1, end_reason: "gone" });
    },
  ],
  [
    "status refreshes the item count and last activity from the thread header",
    async (h) => {
      const f = t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      Object.assign(f.threads[0]!, { itemCount: 42, updatedAt: "2026-11-18T10:00:00.000Z", status: "idle" });
      const status = await h.run(["role", "status", "t", "--json"]);
      expect(status.code).toBe(0);
      expect(JSON.parse(status.out)).toMatchObject({
        team: "t",
        runs: [{ thread: "idle", run: { id: 1, role: "architect", item_count: 42, last_activity_at: "2026-11-18T10:00:00.000Z", context_tokens: null } }],
      });
    },
  ],
  [
    "a run ended while its launch was in flight settles the new thread instead of keeping it",
    async (h) => {
      const f = t3();
      const seam = await t3Seam();
      const restore = __setT3Seam({
        ...seam,
        launch: async (input) => {
          const launched = await seam.launch(input);
          await updateRoleRun(h.store, "t", 1, { end_reason: "manual" });
          return launched;
        },
      });
      let res: CliResult;
      try {
        res = await h.run(["role", "start", "t", "architect"]);
      } finally {
        restore();
      }
      expect(res.code).toBe(1);
      expect(res.err).toContain("run 1 was ended while its thread was launching; thread t3-1 was settled");
      expect(f.threads[0]!.settled).toBe(true);
      expect(f.pinned).toEqual([]);
      expect(await openRoleRuns(h.store, "t")).toEqual([]);
    },
  ],
  [
    "a launch T3 refuses ends the marker and frees the role; a launch that may have reached T3 keeps it",
    async (h) => {
      const f = t3();
      const seam = await t3Seam();
      let fail: T3Error | null = new T3Error("refused", "t3_thread_launch: no");
      const restore = __setT3Seam({
        ...seam,
        launch: async (input) => {
          if (fail) throw fail;
          return seam.launch(input);
        },
      });
      try {
        const refused = await h.run(["role", "start", "t", "architect"]);
        expect(refused.code).toBe(1);
        expect(refused.err).toContain("no thread was made, so the run was ended");
        expect(await leaseHolder(h.store, "role:t:architect")).toBeNull();
        fail = new T3Error("unreachable", "T3 did not answer the command within 30000ms");
        const timedOut = await h.run(["role", "start", "t", "architect"]);
        expect(timedOut.code).toBe(1);
        expect(timedOut.err).toContain("the run stays open with no thread");
        fail = null;
        expect((await h.run(["role", "start", "t", "architect"])).err).toContain("run 2 for t architect has no thread yet");
      } finally {
        restore();
      }
      expect(f.launches).toHaveLength(0);
      expect((await runs(h.store)).map((r) => [r.id, r.end_reason])).toEqual([[1, "gone"], [2, null]]);
    },
  ],
  [
    "end drops the seat that points at the run's thread, and handoffs still name the sentinel (OS-181)",
    async (h) => {
      t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect((await h.run(["role", "start", "t", "sentinel"])).code).toBe(0);
      const registry = storeAgentRegistry(h.store);
      const route = () => teamHandoffTarget({ ticket: "X-1", projectOf: async () => "p", teamOf: async () => "t" });
      expect(await route()).toMatchObject({ kind: "team", target: { agentId: "sentinel-t" } });
      expect((await h.run(["role", "end", "t", "sentinel"])).code).toBe(0);
      expect(await registry.read("sentinel-t")).toBeNull();
      expect(await route()).toMatchObject({ kind: "team", target: { agentId: "sentinel-t" } });
    },
  ],
  [
    "a team removed with --force and added again can start a run (its old lease does not block)",
    async (h) => {
      t3();
      expect((await h.run(["role", "start", "t", "architect"])).code).toBe(0);
      expect((await h.run(["t3", "team", "rm", "t", "--force"])).code).toBe(0);
      expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
      const again = await h.run(["role", "start", "t", "architect"]);
      expect(again.code).toBe(0);
      expect(again.out).toContain("run 2 opened");
      expect(await leaseHolder(h.store, "role:t:architect")).toBe("role-run-2");
    },
  ],
  [
    "refuses an unknown team or role before T3 is asked anything",
    async (h) => {
      const f = t3();
      const team = await h.run(["role", "start", "nope", "architect"]);
      expect(team.code).toBe(1);
      expect(team.err).toContain("no team 'nope'");
      const role = await h.run(["role", "start", "t", "builder"]);
      expect(role.code).toBe(2);
      expect(role.err).toContain("<role> must be one of architect|sentinel|muse");
      expect((await h.run(["role", "end", "t", "architect", "--reason", "bored"])).code).toBe(2);
      expect(f.launches).toHaveLength(0);
    },
  ],
];

test("decision guidance uses live evidence without prescribing a reply", () => {
  expect(DECISION_ROLE_GUIDANCE.architect).toMatch(/^METHOD\n[\s\S]+\nTERMS AND SPECIAL CASES\n[\s\S]+\nDECISION CHECKS\n/);
  expect(DECISION_ROLE_GUIDANCE.architect).not.toMatch(/\b(exam|benchmark|options?|letter|reply|reasoning)\b|facts as true and complete|one character|step by step/i);
});

function fallbackBrief(role: (typeof decisionRoles)[number]): string {
  return `The start brief could not be built (offline); run \`ob role brief t ${role}\`.`;
}

test("both decision roles keep the recovery command when the brief fails", async () => {
  const h = await local();
  const f = t3();
  const backend = storeRoleBackend(h.store);
  backend.briefFacts = async () => { throw new Error("offline"); };
  for (const role of decisionRoles) {
    await startRoleRun(backend, "t", role, f.seam);
    expectSeed(f.launches.at(-1)!.message, role, fallbackBrief(role));
  }
  expect(f.launches).toHaveLength(2);
});

describe("ob role, local", () => {
  for (const [name, body] of CASES) test(name, async () => body(await local()));
});

describe("ob role, over the API", () => {
  for (const [name, body] of CASES) test(name, () => withApi(body));

  test("both decision roles keep the recovery command after guidance when the API brief fails", () =>
    withApi(async h => {
      const f = t3();
      for (const role of decisionRoles) {
        expect((await h.run(["role", "start", "t", role])).code).toBe(0);
        expectSeed(f.launches.at(-1)!.message, role, fallbackBrief(role));
      }
      expect(f.launches).toHaveLength(2);
    }, { failBrief: true }));
});

describe("OS-82: a launch's request id is unique across stores and launches", () => {
  test("roleRunRequestId differs by team and by time", () => {
    const n1 = Date.parse("2026-11-19T11:26:00.000Z");
    expect(roleRunRequestId("a", "architect", 1, n1)).not.toBe(roleRunRequestId("b", "architect", 1, n1));
    expect(roleRunRequestId("a", "architect", 1, n1)).not.toBe(roleRunRequestId("a", "architect", 1, n1 + 1));
  });

  test("run 1 of team t in two stores sends two different clientRequestIds", async () => {
    const f = t3();
    expect((await (await local()).run(["role", "start", "t", "architect"])).code).toBe(0);
    await Bun.sleep(2);
    expect((await (await local()).run(["role", "start", "t", "architect"])).code).toBe(0);
    expect(f.launches).toHaveLength(2);
    const [a, b] = f.launches.map((l) => l.clientRequestId);
    expect(a).toStartWith("ob-role-run-t-architect-1-");
    expect(b).toStartWith("ob-role-run-t-architect-1-");
    expect(a).not.toBe(b);
  });
});

describe("OS-129: role start follows the active models profile", () => {
  test("opens on the active profile's builder.complex model and falls back to Claude Opus when unusable", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const saved = process.env.OB_MODELS_FILE;
    const dir = mkdtempSync(join(tmpdir(), "ob-role-models-"));
    try {
      const f = installFakeT3([REPO], undefined, {}, [
        { providerInstanceId: "antigravity", displayName: "Antigravity", models: [{ id: "gemini-4-neon", options: FAKE_EFFORT_OPTIONS }] },
      ]);
      fake = f;

      const modelsPath = join(dir, "models.jsonc");
      writeFileSync(
        modelsPath,
        JSON.stringify({
          active: "antigravity",
          profiles: {
            antigravity: {
              routes: { "builder.complex": { chain: ["antigravity:gemini-4-neon"], effort: "low" } },
            },
          },
        }),
      );
      process.env.OB_MODELS_FILE = modelsPath;
      const h = await local();
      for (const role of [...decisionRoles, "muse"]) {
        expect((await h.run(["role", "start", "t", role])).code).toBe(0);
        const launch = f.launches.at(-1)!;
        expect(launch.clientRequestId).toMatch(new RegExp(`^ob-role-run-t-${role}-\\d+-[0-9a-z]+$`));
        expect(launch).toStrictEqual({
          projectId: "proj-0",
          title: `t · ${role}`,
          message: expect.any(String),
          modelSelection: { instanceId: "antigravity", model: "gemini-4-neon" },
          runtimeMode: "full-access",
          workspaceStrategy: { type: "root" },
          clientRequestId: expect.any(String),
        });
      }
      expect(f.launches).toHaveLength(3);

      process.env.OB_MODELS_FILE = join(dir, "missing.jsonc");
      const fallback = await (await local()).run(["role", "start", "t", "architect"]);
      expect(fallback.code).toBe(0);
      expect(f.launches[3]!.modelSelection).toEqual({ instanceId: "claudeAgent", model: "claude-opus-5-5" });
    } finally {
      if (saved === undefined) delete process.env.OB_MODELS_FILE;
      else process.env.OB_MODELS_FILE = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runPlace", () => {
  const LOOP = "http://127.0.0.1:3773";
  test("a loopback t3_host with no machine recorded is unknown, never here", () => {
    expect(runPlace({ machine: null, t3_host: LOOP }, "air", LOOP)).toBe("unknown");
  });
  test("another machine on the same loopback T3 is elsewhere", () => {
    expect(runPlace({ machine: "other-box", t3_host: LOOP }, "air", LOOP)).toBe("elsewhere");
  });
  test("a machine name that only starts with this one is elsewhere", () => {
    expect(runPlace({ machine: "air2", t3_host: LOOP }, "air", LOOP)).toBe("elsewhere");
  });
  test("the same machine across case and a .local suffix on the same T3 is here", () => {
    expect(runPlace({ machine: "Air.local", t3_host: LOOP }, "air", LOOP)).toBe("here");
  });
  test("a different T3 URL is elsewhere, with or without a machine recorded", () => {
    expect(runPlace({ machine: null, t3_host: "http://localhost:3773" }, "air", LOOP)).toBe("elsewhere");
    expect(runPlace({ machine: "air", t3_host: "http://localhost:3773" }, "air", LOOP)).toBe("elsewhere");
  });
});
