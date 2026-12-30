// `ob role tick` ends idle role runs and quiet sentinel or muse runs at the context cap (200k),
// after asking it for its successor note. `endCheck` is tested as a table on a fixed clock; `contextTokens` against a
// temp sqlite file shaped like T3's state db; the end pass against a throwaway SQLite store and the fake T3 seam, with an
// injected clock and sleep (the sleep is where the run "writes" its note).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, type CliResult, addProject } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { t3Seam, worktreeRepoOf, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { t3BaseUrl, T3Error, type T3Thread } from "../../../apps/cli/src/t3/client.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import { sendRoleMessage, type RoleMessage } from "../../../apps/cli/src/inbox.ts";
import { markRoleRun, missStep, openRoleRuns, updateRoleRun, writeRoleNote, type RoleRun } from "../../../apps/cli/src/role-run.ts";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { acquireLease, leaseStatus, releaseLease } from "../../cli-coord/src/lease.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { startRoleRun, endOpenRoleRun, storeRoleBackend, storeTickBackend } from "../../../apps/cli/src/commands/role.ts";
import { runSend, storeInboxBackend } from "../../../apps/cli/src/commands/inbox.ts";
import { runRoleTick } from "../../../apps/cli/src/commands/role-tick.ts";
import {
  contextTokens,
  endCheck,
  endPass,
  renderEndResult,
  roleNoteRequestMessage,
  type EndCheckInput,
  type EndPassDeps,
  type EndPassResult,
} from "../../../apps/cli/src/role-end.ts";
import { deliverToRole, type DeliverOutcome } from "../../../apps/cli/src/role-deliver.ts";
import type { TeamRole } from "../../../apps/cli/src/team.ts";

const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const MIN = 60_000;
const NOW = new Date("2026-11-19T12:00:00.000Z");
const ago = (mins: number): string => new Date(NOW.getTime() - mins * MIN).toISOString();

let fake: FakeT3Install | null = null;
let home: string;
let prevHome: string | undefined;

beforeEach(() => {
  prevHome = process.env.HOME;
  home = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "ob-end-home-"));
  process.env.HOME = home;
});

afterEach(() => {
  fake?.restore();
  fake = null;
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

// --- endCheck ---------------------------------------------------------------------------------------------------

const QUIET: EndCheckInput = {
  role: "sentinel",
  thread: { status: "idle", activeRunId: null, pendingRequestCount: 0, settled: false, archived: false },
  queued: 0,
  lastCompletedAt: ago(5),
  startedAt: ago(120),
  unread: 0,
  contextTokens: 50_000,
  nightLocked: false,
};
const at = (patch: Partial<EndCheckInput>): EndCheckInput => ({ ...QUIET, ...patch });

describe("endCheck", () => {
  test.each([
    ["a run in flight", at({ thread: { ...QUIET.thread, status: "running", activeRunId: "r1" } }), { keep: "it has a run in flight (running)" }],
    ["a pending request", at({ thread: { ...QUIET.thread, pendingRequestCount: 1 } }), { keep: "it has 1 pending request(s) waiting on the owner" }],
    ["queued messages", at({ queued: 2 }), { keep: "it holds 2 queued message(s)" }],
    ["an unreadable queue", at({ queued: null }), { keep: "its queue could not be read, so it may be holding messages" }],
    ["unread inbox rows", at({ unread: 3, lastCompletedAt: ago(90) }), { keep: "3 unread messages" }],
    ["one unread inbox row", at({ unread: 1, lastCompletedAt: ago(90) }), { keep: "1 unread message" }],
    ["unread rows under the night lock", at({ unread: 1, lastCompletedAt: ago(90), nightLocked: true }), { end: "idle" }],
    ["60 minutes after the newest completed run", at({ lastCompletedAt: ago(60) }), { end: "idle" }],
    ["59 minutes after", at({ lastCompletedAt: ago(59) }), { keep: "active 59m ago" }],
    ["no runs: 60 minutes after started_at", at({ lastCompletedAt: null, startedAt: ago(60) }), { end: "idle" }],
    ["no runs: 59 minutes after started_at", at({ lastCompletedAt: null, startedAt: ago(59) }), { keep: "active 59m ago" }],
    ["200,000 tokens, active a minute ago", at({ contextTokens: 200_000, lastCompletedAt: ago(1) }), { end: "context" }],
    ["200,000 tokens with unread rows", at({ contextTokens: 200_000, unread: 2, lastCompletedAt: ago(1) }), { end: "context" }],
    ["199,999 tokens", at({ contextTokens: 199_999, lastCompletedAt: ago(1) }), { keep: "active 1m ago" }],
    ["null tokens never ends on context", at({ contextTokens: null, lastCompletedAt: ago(1) }), { keep: "active 1m ago" }],
    ["200,000 tokens mid-turn", at({ contextTokens: 250_000, thread: { ...QUIET.thread, status: "running", activeRunId: "r1" } }), { keep: "it has a run in flight (running)" }],
    ["architect at high context, 59 minutes idle", at({ role: "architect", contextTokens: 420_000, lastCompletedAt: ago(59) }), { keep: "active 59m ago" }],
    ["architect at high context, 60 minutes idle", at({ role: "architect", contextTokens: 420_000, lastCompletedAt: ago(60) }), { end: "idle" }],
    ["architect at high context with unread rows", at({ role: "architect", contextTokens: 420_000, unread: 1, lastCompletedAt: ago(60) }), { keep: "1 unread message" }],
    ["architect at high context mid-turn", at({ role: "architect", contextTokens: 420_000, thread: { ...QUIET.thread, status: "running", activeRunId: "r1" } }), { keep: "it has a run in flight (running)" }],
    ["a settled thread", at({ thread: { ...QUIET.thread, settled: true }, lastCompletedAt: ago(1) }), { end: "idle" }],
    ["an archived thread", at({ thread: { ...QUIET.thread, archived: true }, lastCompletedAt: ago(1) }), { end: "idle" }],
  ] as const)("%s", (_name, input, want) => {
    expect(endCheck(input as EndCheckInput, NOW)).toEqual(want as never);
  });
});

// --- contextTokens -----------------------------------------------------------------------------------------------

describe("contextTokens", () => {
  const T3_TABLE = "create table orchestration_v2_projection_provider_turns (thread_id text, payload_json text)";

  function stateDb(rows: Array<[string, string]>, table = true): string {
    const dir = mkdtempSync(join(home, "t3-"));
    const path = join(dir, "statev2.sqlite");
    const db = new Database(path, { create: true });
    if (table) {
      db.run(T3_TABLE);
      for (const [thread, payload] of rows) db.query("insert into orchestration_v2_projection_provider_turns values (?, ?)").run(thread, payload);
    }
    db.close();
    return path;
  }

  test("reads the newest row's usedTokens for the thread", () => {
    const path = stateDb([
      ["th-1", JSON.stringify({ tokenUsage: { usedTokens: 100_000 } })],
      ["th-2", JSON.stringify({ tokenUsage: { usedTokens: 5 } })],
      ["th-1", JSON.stringify({ tokenUsage: { usedTokens: 133_959 } })],
    ]);
    expect(contextTokens("th-1", path)).toBe(133_959);
    expect(contextTokens("th-2", path)).toBe(5);
  });

  test("null for a missing file, a missing table, a missing row and a non-number", () => {
    expect(contextTokens("th-1", join(home, "nope", "statev2.sqlite"))).toBeNull();
    expect(contextTokens("th-1", stateDb([], false))).toBeNull();
    expect(contextTokens("th-9", stateDb([["th-1", JSON.stringify({ tokenUsage: { usedTokens: 1 } })]]))).toBeNull();
    expect(contextTokens("th-1", stateDb([["th-1", JSON.stringify({ tokenUsage: { usedTokens: "lots" } })]]))).toBeNull();
    expect(contextTokens("th-1", stateDb([["th-1", "not json"]]))).toBeNull();
  });

  test("defaults to ~/.t3/userdata/statev2.sqlite under HOME", () => {
    mkdirSync(join(home, ".t3", "userdata"), { recursive: true });
    const db = new Database(join(home, ".t3", "userdata", "statev2.sqlite"), { create: true });
    db.run(T3_TABLE);
    db.query("insert into orchestration_v2_projection_provider_turns values (?, ?)").run("th-1", JSON.stringify({ tokenUsage: { usedTokens: 42 } }));
    db.close();
    expect(contextTokens("th-1")).toBe(42);
  });
});

test("missStep: no miss marks, a miss under 10 minutes waits, one 10 minutes old or unreadable ends", () => {
  const now = new Date("2026-12-11T10:00:00.000Z");
  expect(missStep({ missing_since: null }, now)).toBe("mark");
  expect(missStep({ missing_since: "2026-12-11T09:51:00.000Z" }, now)).toBe("wait");
  expect(missStep({ missing_since: "2026-12-11T09:50:00.000Z" }, now)).toBe("end");
  expect(missStep({ missing_since: "garbage" }, now)).toBe("end");
});

test("roleNoteRequestMessage names the reason and the note command", () => {
  const idle = roleNoteRequestMessage("t", "architect", "idle");
  expect(idle).toContain("nothing to do for 60 minutes");
  expect(idle).toContain("`ob role note t architect --body-file <file>`");
  expect(roleNoteRequestMessage("t", "sentinel", "context")).toContain("passed 200k tokens");
});

// --- the end pass ------------------------------------------------------------------------------------------------

interface Harness {
  run(args: string[]): Promise<CliResult>;
  store: Store;
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = { run: (args) => runCli(dbPath, args), store: sqliteStoreFor(db) };
  expect((await addProject(h.run, "endp", "--kind", "side", "--team", "t")).code).toBe(0);
  await setConfig(h.store, "repo_checkouts", JSON.stringify({ endp: REPO }));
  return h;
}

/** An open run for `role` on `host`, bound to a quiet fake thread, started `startedMins` before NOW. */
async function openRun(h: Harness, role: TeamRole, opts: { team?: string; host?: string; machine?: string | null; startedMins?: number } = {}): Promise<{ run: RoleRun; thread: T3Thread }> {
  const f = fake ?? (fake = installFakeT3([REPO]));
  const team = opts.team ?? "t";
  const { run } = await markRoleRun(h.store, { team, role, t3Host: opts.host ?? t3BaseUrl(), machine: opts.machine === undefined ? hostname() : opts.machine });
  const threadId = team === "t" ? `th-${role}` : `th-${team}-${role}`;
  const thread: T3Thread = {
    threadId,
    projectId: "proj-0",
    title: `${team} ${role}`,
    status: "idle",
    worktreePath: null,
    branch: null,
    group: null,
    settled: false,
    archived: false,
    model: "claude-opus-5-5",
    providerInstanceId: "claudeAgent",
    activeRunId: null,
    latestRunId: null,
  };
  f.threads.push(thread);
  await updateRoleRun(h.store, team, run.id, { thread_id: threadId });
  const t = h.store.t.roleRun;
  const { eq } = await import("drizzle-orm");
  await h.store.q.update(t).set({ started_at: ago(opts.startedMins ?? 90) }).where(eq(t.id, run.id));
  return { run: (await openRoleRuns(h.store, team, role))[0]!, thread };
}

/** A clock that starts at NOW and a sleep that advances it, calling `onSleep` with the elapsed ms first. */
function clock(onSleep: (elapsedMs: number) => Promise<void> | void = () => {}) {
  let t = NOW.getTime();
  const slept: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      await onSleep(t - NOW.getTime());
      t += ms;
    },
    slept,
    elapsed: () => t - NOW.getTime(),
  };
}

function deps(c: ReturnType<typeof clock>, patch: Partial<EndPassDeps> = {}): EndPassDeps {
  return { now: c.now, sleep: c.sleep, contextTokens: () => 10_000, nightLocked: false, ...patch };
}

async function allRuns(store: Store): Promise<RoleRun[]> {
  const t = store.t.roleRun;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleRun[];
}

async function messages(store: Store): Promise<RoleMessage[]> {
  const t = store.t.roleMessage;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleMessage[];
}

describe("the end pass", () => {
  test("an idle run: one note request, the note stored, the thread settled, end_reason idle, the lease released", async () => {
    const h = await local();
    const { run, thread } = await openRun(h, "architect");
    expect((await leaseStatus(h.store)).map((l) => l.resource)).toContain("role:t:architect");
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", "architect", "line one\nline two\n");
    });
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c));
    expect(fake!.sends).toHaveLength(1);
    expect(fake!.sends[0]).toMatchObject({ threadId: thread.threadId, mode: "queue" });
    expect(fake!.sends[0]!.message).toContain("ob role note t architect");
    expect(res).toMatchObject([{ role: "architect", run_id: run.id, result: "ended", end_reason: "idle", note_lines: 2, context_tokens: 10_000 }]);
    expect(renderEndResult("t", res[0]!)).toEqual([`role tick t architect: run ${run.id} ended (idle), note 2 lines`]);
    expect(thread.settled).toBe(true);
    expect(fake!.unpinned).toEqual([thread.threadId]);
    const [ended] = await allRuns(h.store);
    expect(ended).toMatchObject({ end_reason: "idle", successor_note: "line one\nline two\n", context_tokens: 10_000 });
    expect(ended!.ended_at).not.toBeNull();
    expect((await leaseStatus(h.store)).map((l) => l.resource)).not.toContain("role:t:architect");
  });

  test("a thread already settled: the run ends idle with no note request, and the thread is unpinned", async () => {
    const h = await local();
    const { run, thread } = await openRun(h, "architect");
    thread.settled = true;
    const c = clock();
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c));
    expect(fake!.sends).toEqual([]);
    expect(fake!.unpinned).toEqual([thread.threadId]);
    expect(res).toMatchObject([{ role: "architect", run_id: run.id, result: "ended", end_reason: "idle" }]);
    const [ended] = await allRuns(h.store);
    expect(ended).toMatchObject({ end_reason: "idle" });
    expect((await leaseStatus(h.store)).map((l) => l.resource)).not.toContain("role:t:architect");
  });

  test("a thread already archived: the run ends idle with no note request, and the thread is unpinned", async () => {
    const h = await local();
    const { run, thread } = await openRun(h, "architect");
    thread.archived = true;
    const c = clock();
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c));
    expect(fake!.sends).toEqual([]);
    expect(fake!.unpinned).toEqual([thread.threadId]);
    expect(res).toMatchObject([{ role: "architect", run_id: run.id, result: "ended", end_reason: "idle" }]);
    const [ended] = await allRuns(h.store);
    expect(ended).toMatchObject({ end_reason: "idle" });
    expect((await leaseStatus(h.store)).map((l) => l.resource)).not.toContain("role:t:architect");
  });

  test("no note within 10 minutes: the run stays open, its thread is not settled, and the kept line prints", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    const c = clock();
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c));
    expect(res).toMatchObject([{ result: "no-note" }]);
    expect(renderEndResult("t", res[0]!)).toEqual(["role tick t architect: no note within 10m, run kept"]);
    expect(c.elapsed()).toBe(10 * MIN);
    expect(thread.settled).toBe(false);
    expect((await openRoleRuns(h.store, "t"))).toHaveLength(1);
    expect((await leaseStatus(h.store)).map((l) => l.resource)).toContain("role:t:architect");
  });

  test("a run on another host is skipped by name and its thread is never read", async () => {
    const h = await local();
    await openRun(h, "architect", { host: "http://other-machine.test:3773" });
    const calls: string[] = [];
    const seam = new Proxy({} as T3Seam, {
      get: (_t, prop) => async () => {
        calls.push(String(prop));
        throw new Error(`unexpected T3 call: ${String(prop)}`);
      },
    });
    const c = clock();
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => seam, "t", deps(c));
    expect(calls).toEqual([]);
    expect(renderEndResult("t", res[0]!)).toEqual(["skip t architect: run on http://other-machine.test:3773"]);
  });

  test("a run on another machine on the same loopback T3 is skipped by machine and its thread is never read", async () => {
    const h = await local();
    await openRun(h, "architect", { machine: "other-laptop" });
    const calls: string[] = [];
    const seam = new Proxy({} as T3Seam, {
      get: (_t, prop) => async () => {
        calls.push(String(prop));
        throw new Error(`unexpected T3 call: ${String(prop)}`);
      },
    });
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => seam, "t", deps(clock()));
    expect(calls).toEqual([]);
    expect(renderEndResult("t", res[0]!)).toEqual(["skip t architect: run on other-laptop"]);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(1);
  });

  test("a run with no machine recorded whose thread this T3 does not know is skipped and kept open", async () => {
    const h = await local();
    await openRun(h, "architect", { machine: null });
    fake!.threads.splice(0);
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect(res).toMatchObject([{ result: "skipped", reason: "machine unknown" }]);
    expect((await openRoleRuns(h.store, "t"))[0]).toMatchObject({ machine: null, ended_at: null });
  });

  test("a thread this T3 does not know is kept with missing_since on the first tick, and ended as gone 10 minutes later", async () => {
    const h = await local();
    await openRun(h, "architect", { startedMins: 1 });
    fake!.threads.splice(0);
    const first = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect(first).toMatchObject([{ result: "kept" }]);
    const since = (await openRoleRuns(h.store, "t"))[0]!.missing_since;
    expect(since).not.toBeNull();
    const again = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect(again).toMatchObject([{ result: "kept" }]);
    expect((await openRoleRuns(h.store, "t"))[0]!.missing_since).toBe(since);
    const later = clock();
    await later.sleep(10 * 60_000);
    const last = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(later));
    expect(last).toMatchObject([{ result: "ended" }]);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(0);
    expect((await allRuns(h.store))[0]).toMatchObject({ end_reason: "gone" });
  });

  test("a thread refused on the pass's read but live on the second look under the hold clears missing_since", async () => {
    const h = await local();
    const { run } = await openRun(h, "architect", { startedMins: 1 });
    await updateRoleRun(h.store, "t", run.id, { missing_since: new Date(NOW.getTime() - 60_000).toISOString() });
    const real = await t3Seam();
    let reads = 0;
    const seam: T3Seam = {
      ...real,
      read: async (id, opts) => {
        if (++reads === 1) throw new T3Error("refused", `thread ${id} not found`);
        return real.read(id, opts);
      },
    };
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => seam, "t", deps(clock()));
    expect(reads).toBe(2);
    expect(res).toMatchObject([{ result: "kept" }]);
    expect((await openRoleRuns(h.store, "t"))[0]).toMatchObject({ missing_since: null, ended_at: null });
  });

  test("a thread that is live again clears missing_since and keeps the run", async () => {
    const h = await local();
    const { run, thread } = await openRun(h, "architect", { startedMins: 1 });
    await updateRoleRun(h.store, "t", run.id, { missing_since: new Date().toISOString() });
    expect(fake!.threads).toContain(thread);
    await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect((await openRoleRuns(h.store, "t"))[0]).toMatchObject({ missing_since: null, ended_at: null });
  });

  test("a run with no machine recorded whose thread is live here gets this machine", async () => {
    const h = await local();
    await openRun(h, "architect", { machine: null, startedMins: 1 });
    await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect((await openRoleRuns(h.store, "t"))[0]).toMatchObject({ machine: hostname() });
  });

  test("a busy run is kept, with its reason, and is not asked", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    thread.status = "running";
    thread.activeRunId = "r1";
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock()));
    expect(renderEndResult("t", res[0]!)).toEqual(["role tick t architect: kept (it has a run in flight (running))"]);
    expect(fake!.sends).toEqual([]);
  });

  test("unknown context prints its line once and records null", async () => {
    const h = await local();
    await openRun(h, "architect", { startedMins: 2 });
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock(), { contextTokens: () => null }));
    expect(renderEndResult("t", res[0]!)).toEqual(["role tick t architect: context unknown for th-architect", "role tick t architect: kept (active 2m ago)"]);
  });

  test("two runs due in one pass are both asked first, and the pass waits at most 10 minutes in total", async () => {
    const h = await local();
    await openRun(h, "architect");
    await openRun(h, "sentinel");
    let sendsAtFirstSleep = null as number | null;
    const c = clock(async (elapsed) => {
      sendsAtFirstSleep ??= fake!.sends.length;
      // The sentinel writes its note five minutes in; the architect never does.
      if (elapsed === 5 * MIN) await writeRoleNote(h.store, "t", "sentinel", "s\n");
    });
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c));
    expect(sendsAtFirstSleep).toBe(2);
    expect(c.elapsed()).toBe(10 * MIN);
    expect(res.map((r) => [r.role, r.result])).toEqual([
      ["architect", "no-note"],
      ["sentinel", "ended"],
    ]);
  });

  test.each(["sentinel", "muse"] as const)("a recently active %s at the context cap ends for context", async (role) => {
    const h = await local();
    await openRun(h, role, { startedMins: 1 });
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", role, "n\n");
    });
    const res = await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(c, { contextTokens: () => 200_000 }));
    expect(res).toMatchObject([{ result: "ended", end_reason: "context" }]);
    expect(fake!.sends[0]!.message).toContain("passed 200k tokens");
    expect(fake!.launches).toHaveLength(0);
    expect((await allRuns(h.store))[0]!.note_shown_at).toBeNull();
  });
});

// --- a send that meets an end ------------------------------------------------------------------------------------
// The first two are the model's two traces of the code before the hold (platform/state-machine/model/README.md).

describe("a send that meets the tick's end", () => {
  const CONTEXT = { contextTokens: () => 200_000 };
  const send = (h: Harness, body: string, role: TeamRole = "architect") => sendRoleMessage(h.store, { team: "t", role, from: "someone", kind: "message", body });
  const deliver = (h: Harness, seam: T3Seam = fake!.seam, role: TeamRole = "architect") => deliverToRole(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => seam, "t", role, { waitMs: 0 });
  const end = (h: Harness, c: ReturnType<typeof clock>, patch: Partial<EndPassDeps> = {}, seam: T3Seam = fake!.seam) =>
    endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => seam, "t", deps(c, patch));
  const writesNote = (h: Harness, role: TeamRole = "architect") => clock(async () => {
    await writeRoleNote(h.store, "t", role, "n\n");
  });

  /** The fake's seam, keeping each queued inbox message in the thread's T3 queue, with `before` run ahead of a call. */
  function queueing(before: Partial<Record<"send" | "settle", () => Promise<void>>> = {}): T3Seam {
    const f = fake!;
    return {
      ...f.seam,
      send: async (input) => {
        await before.send?.();
        await f.seam.send(input);
        // The note request is taken by the turn the tick waits for; an inbox message stays queued.
        if (input.clientRequestId?.startsWith("ob-role-msg-")) f.queued.set(input.threadId, [...(f.queued.get(input.threadId) ?? []), { id: input.clientRequestId } as never]);
      },
      settle: async (id) => {
        await before.settle?.();
        await f.seam.settle(id);
      },
    };
  }

  test("a message queued during the note turn keeps the run open", async () => {
    const h = await local();
    const { run, thread } = await openRun(h, "architect");
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", "architect", "n\n");
      await send(h, "late");
      expect(await deliver(h, queueing())).toMatchObject({ kind: "queued", run: { id: run.id } });
    });
    const res = await end(h, c);
    expect(thread.settled).toBe(false);
    expect(res).toMatchObject([{ result: "kept", reason: "it holds 1 queued message(s)", end_reason: null }]);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(1);
  });

  test("an end that meets a delivery about to send keeps the run, so the send reaches a live thread", async () => {
    const h = await local();
    const { thread } = await openRun(h, "sentinel");
    await send(h, "hello", "sentinel");
    let settledAtSend = null as boolean | null;
    let ended: EndPassResult[] = [];
    const seam = queueing({
      send: async () => {
        ended = await end(h, writesNote(h, "sentinel"), CONTEXT);
        settledAtSend = thread.settled;
      },
    });
    expect(await deliver(h, seam, "sentinel")).toMatchObject({ kind: "queued" });
    expect(settledAtSend).toBe(false);
    expect(ended).toMatchObject([{ result: "kept", reason: "a delivery or another end holds it" }]);
    expect(await allRuns(h.store)).toMatchObject([{ ended_at: null }]);
  });

  test("a send that meets the end is stored, unread, and delivered by the next one", async () => {
    const h = await local();
    const { run } = await openRun(h, "architect");
    let met: DeliverOutcome | null = null;
    const seam = queueing({
      settle: async () => {
        await send(h, "just too late");
        met = await deliver(h);
      },
    });
    expect(await end(h, writesNote(h), {}, seam)).toMatchObject([{ result: "ended", end_reason: "idle" }]);
    expect(met as DeliverOutcome | null).toEqual({ kind: "held" });
    expect(await messages(h.store)).toMatchObject([{ read_at: null }]);

    const next = await deliver(h);
    expect(next.kind).toBe("started");
    expect(next).not.toMatchObject({ run: { id: run.id } });
    expect(fake!.launches.at(-1)!.message).toContain("just too late");
    expect((await messages(h.store))[0]!.read_at).not.toBeNull();
  });

  test("a message stored during the note turn keeps a high-context architect, but a sentinel still ends", async () => {
    for (const [role, want] of [["architect", { result: "kept", reason: "1 unread message" }], ["sentinel", { result: "ended", end_reason: "context" }]] as const) {
      const h = await local();
      fake?.restore();
      fake = null;
      await openRun(h, role);
      const c = clock(async () => {
        await writeRoleNote(h.store, "t", role, "n\n");
        await send(h, "stored only", role);
      });
      expect(await end(h, c, CONTEXT)).toMatchObject([want]);
      expect((await messages(h.store))[0]!.read_at).toBeNull();
      expect(fake!.launches).toHaveLength(0);
    }
  });

  for (const mode of ["night", "threadless"] as const) {
    test(`explicit context end stays idle after settlement: ${mode}`, async () => {
      const h = await local();
      const b = storeRoleBackend(h.store);
      fake = installFakeT3([REPO]);
      if (mode === "threadless") await b.mark("t", "architect", t3BaseUrl(), hostname());
      else await openRun(h, "architect");
      if (mode === "night") {
        const { startNight } = await import("../../../apps/cli/src/night.ts");
        await startNight(h.store, { until: new Date(Date.now() + 3600000).toISOString(), host: hostname() });
      }
      const result = await endOpenRoleRun(b, "t", "architect", "context", async () => fake!.seam);
      expect(result.ended_at).not.toBeNull();
      expect(result.end_reason).toBe("context");
      expect(fake!.launches).toHaveLength(0);
      expect(await b.open("t")).toHaveLength(0);
    });
  }

  test("a manual start waiting on context settlement opens the next run", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    const s = fake!.seam;
    const settle = s.settle;
    let concurrent: ReturnType<typeof startRoleRun> | undefined;
    s.settle = async id => {
      concurrent = startRoleRun(b, "t", "architect", s);
      return settle(id);
    };
    await endOpenRoleRun(b, "t", "architect", "context", async () => s);
    expect((await concurrent)?.run.id).toBe(2);
    expect(fake!.launches).toHaveLength(1);
  });

  test("a confirmed missing predecessor ends without launching, a busy refusal keeps ownership", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    const s = fake!.seam;
    const end = () => endOpenRoleRun(b, "t", "architect", "context", async () => s);
    s.settle = async () => { throw new T3Error("refused", "busy"); };
    await expect(end()).rejects.toThrow("busy");
    expect(await b.open("t")).toHaveLength(1);
    s.settle = async () => { throw new T3Error("refused", "gone", undefined, "thread_not_found"); };
    expect((await end()).end_reason).toBe("context");
    expect(await b.open("t")).toHaveLength(0);
    expect(fake!.launches).toHaveLength(0);
  });

  async function legacyLaunch(h: Harness, inboxIds: number[] = []) {
    const b = storeRoleBackend(h.store);
    const ended = await endOpenRoleRun(b, "t", "architect", "context", async () => fake!.seam);
    const { run } = await b.mark("t", "architect", t3BaseUrl(), hostname());
    await setConfig(h.store, "role_handoff_t", JSON.stringify({
      predecessor: 1, predecessorThread: ended.thread_id, endedAt: ended.ended_at, attempts: 1,
      launch: { machine: hostname(), t3_host: t3BaseUrl(), startedAt: run.started_at, runId: run.id,
        projectId: "proj-0", clientRequestId: "legacy-request", title: "architect", noteRun: null, inboxIds, steps: [] },
    }));
  }

  test("a confirmed absent launch clears after the grace period, never from an incomplete listing", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    const s = fake!.seam;
    const c = clock();
    await legacyLaunch(h);
    const { reconcileHandoff } = await import("../../../apps/cli/src/role-handoff.ts");
    const remote = await reconcileHandoff({ ...b, host: () => "other-machine" }, "t", async () => { throw new Error("wrong T3"); }, c.now);
    expect(remote?.handoff.skipReason).toBe("launch belongs to another machine");
    const recover = () => reconcileHandoff(b, "t", async () => s, c.now);
    expect((await recover())?.handoff.failure).toBeTruthy();
    await c.sleep(600000);
    const list = s.list;
    s.list = async opts => ({ ...await list(opts), nextCursor: 1 });
    expect((await recover())?.handoff.failure).toBeTruthy();
    expect(fake!.launches).toHaveLength(0);
    await startRoleRun(b, "t", "sentinel", s);
    // The fake list omits dates, while a header read can still date this old, settled non-seat.
    const old = { ...fake!.threads[0]!, threadId: "old", title: "earlier run", settled: true };
    fake!.threads.push(old);
    const page = await list({ projectId: "proj-0" });
    s.list = async opts => ({ ...page, threads: page.threads.slice(opts.cursor ?? 0, (opts.cursor ?? 0) + 1), nextCursor: (opts.cursor ?? 0) < 2 ? (opts.cursor ?? 0) + 1 : null });
    expect((await recover())?.handoff.failure).toBeTruthy();
    old.createdAt = "2020-01-01T00:00:00.000Z";
    expect((await recover())?.handoff.skipReason).toBe("launch absent");
    expect(await b.open("t", "architect")).toHaveLength(0);
    expect(fake!.launches).toHaveLength(1);
    expect(await recover()).toBeNull();
  });

  test("a verified live run from another client supersedes a refused handoff", async () => {
    const h = await local();
    const { run } = await openRun(h, "architect");
    await setConfig(h.store, "role_handoff_t", JSON.stringify({ attempts: 1, predecessor: 0, endedAt: ago(1) }));
    const b = storeRoleBackend(h.store);
    const started = await startRoleRun(b, "t", "architect", fake!.seam);
    expect(started.run.id).toBe(run.id);
    expect(fake!.launches).toHaveLength(0);
    expect((await endOpenRoleRun(b, "t", "architect", "manual", async () => fake!.seam)).end_reason).toBe("manual");
  });

  test("manual end cancels a refused launch while preserving the note", async () => {
    const h = await local();
    await openRun(h, "architect");
    await writeRoleNote(h.store, "t", "architect", "pending");
    expect((await h.run(["role", "end", "t", "architect", "--reason", "context"])).code).toBe(0);
    await setConfig(h.store, "role_handoff_t", JSON.stringify({ attempts: 1, predecessor: 1, endedAt: ago(1) }));
    const cancelled = await h.run(["role", "end", "t", "architect", "--json"]);
    expect(JSON.parse(cancelled.out)).toMatchObject({ recoveryCancelled: true });
    expect((await h.run(["role", "tick", "--team", "t"])).code).toBe(0);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(0);
    expect((await allRuns(h.store))[0]!.note_shown_at).toBeNull();
  });

  test("a paused team's competing run can still be ended after a refusal", async () => {
    const h = await local();
    await openRun(h, "architect");
    await setConfig(h.store, "role_handoff_t", JSON.stringify({ attempts: 1, predecessor: 0, endedAt: ago(1) }));
    await h.run(["project", "pause", "endp"]);
    expect((await h.run(["role", "end", "t", "architect"])).code).toBe(0);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(0);
  });

  test("a settled competing seat retires the stale intent before the end pass", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    thread.settled = true;
    await setConfig(h.store, "role_handoff_t", JSON.stringify({ attempts: 1, predecessor: 0, endedAt: ago(1) }));
    expect((await h.run(["role", "tick", "--team", "t"])).code).toBe(0);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(0);
  });

  test("an older client ending an ambiguous marker stops its verified thread without relaunching", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    const s = fake!.seam;
    await legacyLaunch(h);
    fake!.threads.push({ ...fake!.threads[0]!, threadId: "legacy", title: "legacy-request", settled: false, latestRunId: "turn" });
    await b.update("t", 2, { end_reason: "manual" });
    const { reconcileHandoff } = await import("../../../apps/cli/src/role-handoff.ts");
    expect((await reconcileHandoff(b, "t", async () => s))?.handoff.skipReason).toBe("successor already ended");
    expect(fake!.threads[1]!.settled).toBe(true);
    expect(fake!.launches).toHaveLength(0);
    expect(await reconcileHandoff(b, "t", async () => s)).toBeNull();
  });

  for (const mode of ["delivery", "manual start"]) {
    test(`the first ${mode} after retirement queues overflow outside the brief`, async () => {
      const h = await local();
      await openRun(h, "architect");
      if (mode === "manual start") await writeRoleNote(h.store, "t", "architect", "saved");
      for (let i = 0; i < 12; i++) await send(h, String(i).padEnd(1000, "x"));
      await endOpenRoleRun(storeRoleBackend(h.store), "t", "architect", "context", async () => fake!.seam);
      expect((await messages(h.store)).every(m => !m.read_at)).toBe(true);
      if (mode === "delivery") expect((await deliver(h)).kind).toBe("started");
      else await startRoleRun(storeRoleBackend(h.store), "t", "architect", fake!.seam);
      expect(fake!.launches).toHaveLength(1);
      expect(fake!.sends).toHaveLength(8);
      expect((await messages(h.store)).every(m => m.read_at)).toBe(true);
    });
  }

  test("a note turn longer than T3's wait cap is polled before settlement", async () => {
    const h = await local();
    await openRun(h, "sentinel");
    const c = clock(async () => { await writeRoleNote(h.store, "t", "sentinel", "context"); });
    let calls = 0;
    fake!.seam.wait = async (_id, ms) => {
      expect(ms).toBe(45000);
      return { runId: null, status: "idle", timedOut: ++calls === 1 };
    };
    expect((await end(h, c, CONTEXT))[0]!.result).toBe("ended");
    expect(calls).toBe(2);
  });

  test("a title-only recovered successor stays unverified on reuse", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    await legacyLaunch(h);
    fake!.threads.push({ ...fake!.threads[0]!, threadId: "manual", title: "legacy-request", settled: false, latestRunId: "turn" });
    const { reconcileHandoff } = await import("../../../apps/cli/src/role-handoff.ts");
    expect((await reconcileHandoff(b, "t", async () => fake!.seam))?.handoff.successorRunId).toBe(2);
    await startRoleRun(b, "t", "architect", fake!.seam);
    expect(fake!.groups).toEqual([]);
    expect(fake!.launches).toEqual([]);
  });

  test("a lost inbox acknowledgment resumes the same launch without sending the brief twice", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "first line\nsecond line");
    const b = storeRoleBackend(h.store);
    b.readMessages = async () => { throw new Error("store unavailable"); };
    const s = fake!.seam;
    await legacyLaunch(h, [(await messages(h.store))[0]!.id]);
    fake!.threads.push({ ...fake!.threads[0]!, threadId: "legacy", title: "legacy-request", settled: false, latestRunId: "turn" });
    const { reconcileHandoff } = await import("../../../apps/cli/src/role-handoff.ts");
    expect((await reconcileHandoff(b, "t", async () => s))?.handoff.failure).toContain("verify run 2");
    expect((await messages(h.store))[0]!.read_at).toBeNull();
    s.launchByRequest = async key => key === "legacy-request" ? "legacy" : null;
    const recovered = await reconcileHandoff(storeRoleBackend(h.store), "t", async () => s);
    expect(fake!.groups.map(g => g.threadId)).toEqual(["legacy"]);
    expect(recovered?.handoff.successorRunId).toBe(2);
    expect(fake!.launches).toHaveLength(0);
    expect(fake!.sends).toHaveLength(0);
    expect((await messages(h.store))[0]!.read_at).not.toBeNull();
  });

  test("delivery after context retirement drains late messages under the same hold and excludes competing delivery", async () => {
    const h = await local();
    await openRun(h, "architect");
    const b = storeRoleBackend(h.store);
    const inbox = storeInboxBackend(h.store);
    const s = fake!.seam;
    const launch = s.launch;
    s.launch = async input => {
      await send(h, "during launch");
      expect(await deliverToRole(b, inbox, async () => s, "t", "architect", { waitMs: 0 })).toEqual({ kind: "held" });
      return launch(input);
    };
    const queue = s.send;
    s.send = async input => {
      if (input.message.startsWith("during launch")) await send(h, "during drain");
      return queue(input);
    };
    await endOpenRoleRun(b, "t", "architect", "context", async () => s);
    await send(h, "wake");
    expect((await deliver(h)).kind).toBe("started");
    expect(fake!.launches).toHaveLength(1);
    expect(fake!.sends.map(x => x.message.split("\n")[0])).toEqual(["during launch", "during drain"]);
    expect((await messages(h.store)).every(m => m.read_at)).toBe(true);
    expect(await deliverToRole(b, inbox, async () => s, "t", "architect")).toEqual({ kind: "idle" });
  });

  test("a settle T3 refuses is asked once and keeps the run", async () => {
    const h = await local();
    await openRun(h, "architect");
    let asked = 0;
    const seam = queueing({
      settle: async () => {
        asked++;
        throw new T3Error("refused", "a run is active");
      },
    });
    expect(await end(h, writesNote(h), {}, seam)).toMatchObject([{ result: "kept" }]);
    expect(asked).toBe(1);
    expect(await openRoleRuns(h.store, "t")).toHaveLength(1);
  });

  test("a run ended by hand while the tick waits for its note is not ended again", async () => {
    const h = await local();
    const { run } = await openRun(h, "architect");
    let settles = 0;
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", "architect", "n\n");
    });
    const seam: T3Seam = {
      ...fake!.seam,
      settle: async () => {
        settles++;
      },
      wait: async (...a) => {
        await updateRoleRun(h.store, "t", run.id, { end_reason: "manual" });
        return fake!.seam.wait(...a);
      },
    };
    expect(await end(h, c, {}, seam)).toMatchObject([{ result: "skipped", reason: `run ${run.id} ended while the tick checked it` }]);
    expect(settles).toBe(0);
    expect(await allRuns(h.store)).toMatchObject([{ end_reason: "manual" }]);
  });

  // --- the hold itself ---

  const KEY = "role-delivery:t:architect";
  /** Another process's hold, last beaten `agoMs` ago. */
  async function heldElsewhere(h: Harness, agoMs = 0): Promise<void> {
    const { eq } = await import("drizzle-orm");
    const l = h.store.t.lease;
    await h.store.q.delete(l).where(eq(l.resource, KEY));
    await acquireLease(h.store, KEY, "someone-else", 300);
    const beat = new Date(Date.now() - agoMs).toISOString();
    await h.store.q.update(l).set({ heartbeat_at: beat, acquired_at: beat }).where(eq(l.resource, KEY));
  }
  const holdRow = async (h: Harness) => (await leaseStatus(h.store)).filter((l) => l.resource === KEY).map((l) => l.holder);

  test("an expired hold blocks neither a delivery nor an end, and each releases its own", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "hello");
    await heldElsewhere(h, 301_000);
    expect(await deliver(h)).toMatchObject({ kind: "queued" });
    expect(await holdRow(h)).toEqual([]);
    await heldElsewhere(h, 301_000);
    expect(await end(h, writesNote(h))).toMatchObject([{ result: "ended" }]);
    expect(await holdRow(h)).toEqual([]);
  });

  test("a delivery waits for a live hold, and goes through once it is released", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "hello");
    await heldElsewhere(h);
    const c = clock(async (elapsed) => {
      if (elapsed >= 3_000) await releaseLease(h.store, KEY, "someone-else");
    });
    const got = await deliverToRole(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => fake!.seam, "t", "architect", { now: c.now, sleep: c.sleep });
    expect(got.kind).toBe("queued");
    expect(c.elapsed()).toBe(4_000);
  });

  test("an end waits for a brief hold, so an idle run does not stay for another hour", async () => {
    const h = await local();
    await openRun(h, "architect");
    let sleeps = 0;
    const c = clock(async () => {
      if (sleeps++ === 0) {
        await writeRoleNote(h.store, "t", "architect", "n\n");
        await heldElsewhere(h);
      } else await releaseLease(h.store, KEY, "someone-else");
    });
    expect(await end(h, c)).toMatchObject([{ result: "ended", end_reason: "idle" }]);
    expect(sleeps).toBe(2);
  });

  test("a delivery that waited 30 seconds leaves the message unread, and the other holder keeps the hold", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "hello");
    await heldElsewhere(h);
    const c = clock();
    const got = await deliverToRole(storeRoleBackend(h.store), storeInboxBackend(h.store), async () => fake!.seam, "t", "architect", { now: c.now, sleep: c.sleep });
    expect(got).toEqual({ kind: "held" });
    expect(c.elapsed()).toBe(30_000);
    expect(fake!.sends).toEqual([]);
    expect(await messages(h.store)).toMatchObject([{ read_at: null }]);
    expect(await holdRow(h)).toEqual(["someone-else"]);
  });

  test("ob send says the next tick delivers a message whose role is held, and exits 0", async () => {
    const h = await local();
    await openRun(h, "architect");
    await heldElsewhere(h);
    const ctx: Parameters<typeof runSend>[0] = { mode: "human", flags: {}, args: ["t", "architect", "hello"] };
    const out = spyOn(console, "log").mockImplementation(() => {});
    try {
      await runSend(ctx, storeInboxBackend(h.store), () => deliver(h));
      expect(out.mock.calls.flat()).toEqual(["t architect: message #1 stored; its run is ending or taking another delivery; message stored, the next tick delivers it"]);
    } finally {
      out.mockRestore();
    }
    expect(ctx.exit).toBeUndefined();
    expect(await messages(h.store)).toMatchObject([{ read_at: null }]);
  });

  test("a delivery that lost its hold stops before the next send, with what it sent marked read", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "one");
    await send(h, "two");
    const seam = queueing({ send: () => heldElsewhere(h) });
    await expect(deliver(h, seam)).rejects.toThrow("lost its hold");
    expect(fake!.sends).toHaveLength(1);
    expect((await messages(h.store)).map((m) => m.read_at !== null)).toEqual([true, false]);
  });

  test("an end that lost its hold does not settle", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    let queueReads = 0;
    const seam: T3Seam = {
      ...fake!.seam,
      queue: async (id) => {
        if (++queueReads === 2) await heldElsewhere(h);
        return fake!.seam.queue(id);
      },
    };
    expect(await end(h, writesNote(h), {}, seam)).toMatchObject([{ result: "kept", reason: "the tick lost its hold on it" }]);
    expect(thread.settled).toBe(false);
  });

  test("a message that arrives while a delivery sends goes out in its second look", async () => {
    const h = await local();
    await openRun(h, "architect");
    await send(h, "one");
    let more = true;
    const seam = queueing({
      send: async () => {
        if (more) await send(h, "two");
        more = false;
      },
    });
    const got = await deliver(h, seam);
    expect(got).toMatchObject({ kind: "queued" });
    expect(fake!.sends.map((s) => s.message.split("\n")[0])).toEqual(["one", "two"]);
    expect((await messages(h.store)).every((m) => m.read_at !== null)).toBe(true);
  });

  test("ob role end waits for the hold, is refused when it stays taken, and is not refused for a queued message", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    fake!.queued.set(thread.threadId, [{ id: "q1" } as never]);
    await heldElsewhere(h);
    const manual = () => {
      const c = clock();
      return endOpenRoleRun(storeRoleBackend(h.store), "t", "architect", undefined, async () => fake!.seam, { now: c.now, sleep: c.sleep });
    };
    await expect(manual()).rejects.toThrow("another delivery or end");
    expect(thread.settled).toBe(false);
    await releaseLease(h.store, KEY, "someone-else");
    expect(await manual()).toMatchObject({ end_reason: "manual" });
    expect(thread.settled).toBe(true);
    expect(await holdRow(h)).toEqual([]);
  });
});

describe("ob role tick runs the end pass", () => {
  test("quiet architects keep the same runs through rising and falling context on two teams", async () => {
    const h = await local();
    expect((await addProject(h.run, "second", "--kind", "side", "--team", "u")).code).toBe(0);
    await setConfig(h.store, "repo_checkouts", JSON.stringify({ endp: REPO, second: REPO }));
    const first = await openRun(h, "architect", { startedMins: 1 });
    const second = await openRun(h, "architect", { team: "u", startedMins: 1 });
    second.thread.model = "gpt-6.3-astra";
    second.thread.providerInstanceId = "codex";
    const architectLeases = async () => (await leaseStatus(h.store)).filter((lease) => lease.resource.endsWith(":architect"));
    const leasesBefore = await architectLeases();
    expect(leasesBefore.map((lease) => lease.resource).sort()).toEqual(["role:t:architect", "role:u:architect"]);
    const c = clock(async () => {
      // If a tick requests a note, let it reach settlement.
      for (const { run } of [first, second]) await writeRoleNote(h.store, run.team, "architect", "saved");
    });
    const ctx = { mode: "quiet" as const, flags: {}, exit: 0 };
    for (const tokens of [199_999, 200_000, 420_000, 420_000, 75_000]) {
      await runRoleTick(ctx, storeTickBackend(h.store), () => t3Seam(), { now: c.now, sleep: c.sleep, contextTokens: () => tokens });
      expect(ctx.exit).toBe(0);
      for (const { run, thread } of [first, second]) {
        expect(await openRoleRuns(h.store, run.team, "architect")).toMatchObject([
          { id: run.id, thread_id: thread.threadId, context_tokens: tokens },
        ]);
        expect(thread.settled).toBe(false);
      }
      expect(await architectLeases()).toEqual(leasesBefore);
      expect(fake!.sends).toHaveLength(0);
      expect(fake!.unpinned).toHaveLength(0);
      expect(fake!.launches).toHaveLength(0);
    }
  });

  test("automatic sentinel and explicit architect context ends stay quiet across teams and later ticks", async () => {
    const h = await local();
    await openRun(h, "sentinel", { startedMins: 1 });
    expect((await addProject(h.run, "second", "--kind", "side", "--team", "u")).code).toBe(0);
    await setConfig(h.store, "repo_checkouts", JSON.stringify({ endp: REPO, second: REPO }));
    expect((await h.run(["role", "start", "u", "architect"])).code).toBe(0);
    expect((await h.run(["role", "end", "u", "architect", "--reason", "context"])).code).toBe(0);
    await setConfig(h.store, "role_handoff_u", JSON.stringify({ attempts: 2, predecessor: 2, endedAt: ago(1) }));
    const c = clock(async () => { await writeRoleNote(h.store, "t", "sentinel", "saved"); });
    const ctx = { mode: "quiet" as const, flags: {}, exit: 0 };
    for (let i = 0; i < 3; i++) {
      await runRoleTick(ctx, storeTickBackend(h.store), () => t3Seam(), { now: c.now, sleep: c.sleep, contextTokens: () => 200_000 });
      expect(ctx.exit).toBe(0);
      expect(fake!.launches).toHaveLength(1); // Only the explicit start on u.
      for (const team of ["t", "u"]) expect(await openRoleRuns(h.store, team)).toHaveLength(0);
    }
    expect(await allRuns(h.store)).toMatchObject([
      { role: "sentinel", end_reason: "context" },
      { role: "architect", end_reason: "context" },
    ]);
  });

  test("the tick ends a high-context architect with no unread rows after 60 minutes idle", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect", { startedMins: 60 });
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", "architect", "n\n");
    });
    const ctx = { mode: "quiet" as const, flags: {}, exit: 0 };
    await runRoleTick(ctx, storeTickBackend(h.store), () => t3Seam(), { now: c.now, sleep: c.sleep, contextTokens: () => 420_000 });
    expect(ctx.exit).toBe(0);
    expect(thread.settled).toBe(true);
    expect(await allRuns(h.store)).toMatchObject([{ end_reason: "idle", context_tokens: 420_000 }]);
  });

  test("under the night lock the tick still ends an idle run with an unread row, and the row stays unread", async () => {
    const h = await local();
    const { thread } = await openRun(h, "architect");
    await sendRoleMessage(h.store, { team: "t", role: "architect", from: "someone", kind: "message", body: "for the morning" });
    mkdirSync(join(home, ".cache"), { recursive: true });
    writeFileSync(join(home, ".cache", "ob-good-night"), new Date(Date.now() + 6 * 60 * MIN).toISOString());
    const c = clock(async () => {
      await writeRoleNote(h.store, "t", "architect", "n\n");
    });
    const ctx = { mode: "quiet" as const, flags: {}, exit: 0 };
    await runRoleTick(ctx, storeTickBackend(h.store), () => t3Seam(), { now: c.now, sleep: c.sleep, contextTokens: () => 1 });
    expect(fake!.sends).toHaveLength(1);
    expect(thread.settled).toBe(true);
    expect(await messages(h.store)).toMatchObject([{ body: "for the morning", read_at: null }]);
  });

  test("ob role status shows the context tokens the last tick read", async () => {
    const h = await local();
    await openRun(h, "architect", { startedMins: 1 });
    await endPass(storeRoleBackend(h.store), storeInboxBackend(h.store), () => t3Seam(), "t", deps(clock(), { contextTokens: () => 123_456 }));
    const status = await h.run(["role", "status", "t"]);
    expect(status.code).toBe(0);
    expect(status.out).toContain("123456 context tokens");
  });
});
