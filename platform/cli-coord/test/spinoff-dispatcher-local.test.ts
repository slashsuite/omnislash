// A spinoff queued from this machine records the T3 thread it was dispatched from and no dispatcher user: only
// the API's scoped token names a user. A row a user dispatched has its readying note sent to that user's thread,
// never to the team's inbox or sentinel; an owner's row still goes to the sentinel.
import { liveRead, openRunsOnSeats } from "../../../apps/cli/test/role-run-fixture.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeRepoDir, freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { t3BaseUrl, T3Error, type T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { clientRequestIdFor, __setReadyNoteRetryMs, __setT3Seam, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { registerAgent } from "../src/agent.ts";
import { enqueueSpinoff } from "../src/commands/spinoff.ts";
import { __setSh } from "./sh-no-pr.ts";

const restores: Array<() => void> = [];
let savedThread: string | undefined;
let savedCache: string | undefined;
beforeEach(() => {
  savedThread = process.env.T3CODE_THREAD_ID;
  savedCache = process.env.OB_USAGE_T3_CACHE;
  delete process.env.T3CODE_THREAD_ID; // a builder runs this suite from a T3 thread; each test says which it is
  process.env.OB_USAGE_T3_CACHE = join(tmpdir(), "ob-dispatcher-no-such-cache.json");
});
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
  if (savedThread === undefined) delete process.env.T3CODE_THREAD_ID;
  else process.env.T3CODE_THREAD_ID = savedThread;
  if (savedCache === undefined) delete process.env.OB_USAGE_T3_CACHE;
  else process.env.OB_USAGE_T3_CACHE = savedCache;
});
let restoreRetry: () => void = () => {};
beforeAll(() => {
  restoreRetry = __setReadyNoteRetryMs(0);
});
afterAll(() => restoreRetry());

type Db = ReturnType<typeof openDb>;
const columnsOf = (db: Db, id: number) =>
  db.query("SELECT dispatched_by, dispatcher_thread_id FROM spinoff WHERE id = ?").get(id) as { dispatched_by: string | null; dispatcher_thread_id: string | null };

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  restores.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("ob spinoff queue records the dispatching thread", () => {
  async function queue(threadEnv: string | undefined) {
    const dbPath = freshDbPath();
    const db = openDb(dbPath, { create: true });
    const id = await createItem(db, { type: "task", title: "A ticket", body: "## Done when\n- a test" });
    restores.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    const repo = fakeRepoDir();
    const t3 = installFakeT3([repo]);
    restores.push(t3.restore);
    if (threadEnv !== undefined) process.env.T3CODE_THREAD_ID = threadEnv;
    const res = await runCli(dbPath, ["spinoff", "queue", id, "--repo", repo, "--branch", "build-x", "--worktree", tempDir("ob-disp-wt-"), "--brief", "b", "--no-check", "test"]);
    expect(res.code, res.err).toBe(0);
    return db.query("SELECT dispatched_by, dispatcher_thread_id FROM spinoff").all() as Array<{ dispatched_by: string | null; dispatcher_thread_id: string | null }>;
  }

  test("from a T3 thread: the thread id, and no dispatcher user", async () => {
    expect(await queue("  thread-local  ")).toEqual([{ dispatched_by: null, dispatcher_thread_id: "thread-local" }]);
  });

  test("outside a T3 thread, or with a blank one: neither", async () => {
    expect(await queue(undefined)).toEqual([{ dispatched_by: null, dispatcher_thread_id: null }]);
    expect(await queue("   ")).toEqual([{ dispatched_by: null, dispatcher_thread_id: null }]);
  });
});

describe("the dispatcher columns are written on insert only", () => {
  test("a second dispatcher's dedup keeps the first; a new row after a failed one takes the new dispatcher", async () => {
    const db = openDb(freshDbPath(), { create: true });
    const base = { ticketRef: "OS-1", repo: "/r/omnibus", branch: "os-1", mode: "interactive" as const, brief: "b" };
    const first = await enqueueSpinoff(db, { ...base, dispatchedBy: "alice", dispatcherThreadId: "thread-a" });
    const again = await enqueueSpinoff(db, { ...base, dispatchedBy: "bob", dispatcherThreadId: "thread-b" });
    expect(again.deduped).toBe(true);
    expect(again.row.id).toBe(first.row.id);
    expect(columnsOf(db, first.row.id)).toEqual({ dispatched_by: "alice", dispatcher_thread_id: "thread-a" });

    db.query("UPDATE spinoff SET status = 'failed' WHERE id = ?").run(first.row.id);
    const fresh = await enqueueSpinoff(db, { ...base, dispatchedBy: "bob", dispatcherThreadId: "thread-b" });
    expect(fresh.deduped).toBe(false);
    expect(columnsOf(db, fresh.row.id)).toEqual({ dispatched_by: "bob", dispatcher_thread_id: "thread-b" });
    expect(columnsOf(db, first.row.id)).toEqual({ dispatched_by: "alice", dispatcher_thread_id: "thread-a" });
  });
});

/** A seam whose send throws the next `failures` times; every attempt is recorded. */
function seamOf(failures = 0): { seam: T3Seam; sends: T3SendInput[] } {
  let left = failures;
  const sends: T3SendInput[] = [];
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not used by the note path`);
  };
  const seam = {
    interrupt: async () => {},
    projects: unused("projects"),
    capabilities: unused("capabilities"),
    list: unused("list"),
    read: liveRead,
    launch: unused("launch"),
    rename: unused("rename"),
    settle: async () => {},
    send: async (input: T3SendInput) => {
      sends.push(input);
      if (left > 0) {
        left--;
        throw new T3Error("unreachable", "T3 server not reachable");
      }
    },
    wait: async () => ({ runId: null, status: "idle", timedOut: false }),
    queue: async () => ({ items: [], complete: true }),
    pin: async () => {},
    unpin: async () => {},
    disableAutoSettle: async () => {},
    queueCancel: async () => {},
  } as unknown as T3Seam;
  return { seam, sends };
}

/** The git facts the handoff reads: a clean worktree, a State: line, one commit past the base. */
function fakeGit(): void {
  restores.push(
    __setSh((cmd) => {
      const line = cmd.join(" ");
      if (line.includes("status --porcelain")) return { ok: true, err: "", out: "" };
      if (line.includes("rev-list --count")) return { ok: true, err: "", out: "1\n" };
      if (line.includes("log --format=%B")) return { ok: true, err: "", out: "fix: y\n\nState: landable\n" };
      if (line.includes("rev-parse")) return { ok: true, err: "", out: "abc1234def\n" };
      return { ok: true, err: "", out: "" };
    }),
  );
}

/** A launched row for `ref` on an omnislash item, with its builder registered. */
async function launchedRow(db: Db, ref: string, dispatch: { by: string | null; thread: string | null }): Promise<number> {
  const wt = tempDir(`ob-disp-${ref}-`);
  const branch = `ob-${ref}`;
  const { row } = await enqueueSpinoff(db, {
    ticketRef: ref,
    repo: "/r/personal",
    branch,
    mode: "interactive",
    brief: "b",
    worktree: wt,
    dispatchedBy: dispatch.by,
    dispatcherThreadId: dispatch.thread,
  });
  const itemId = await createItem(db, { type: "task", title: `work ${ref}`, projectId: "omnislash" });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = ?, launcher = 't3', t3_thread_id = ?, base_sha = 'base123', item_id = ? WHERE id = ?").run(
    branch,
    `builder-${ref}`,
    itemId,
    row.id,
  );
  await registerAgent(db, { id: branch, ticket: ref, branch, worktree: wt, status: "readying", note: "gate green", ttlS: 900 });
  return row.id;
}

/** Omnislash is a team with a sentinel; alice's row (`dispatch`) sits beside bob's. */
async function seed(dispatch: { by: string | null; thread: string | null }) {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  db.query("INSERT INTO project_group (name, created_at) VALUES ('omnislash', '2026-11-17T00:00:00Z')").run();
  db.query("INSERT INTO project (id, name, kind, created_at, group_name) VALUES ('omnislash', 'omnislash', 'side', '2026-11-17T00:00:00Z', 'omnislash')").run();
  const id = await launchedRow(db, "501", dispatch);
  await launchedRow(db, "502", { by: "bob", thread: "thread-b" });
  await registerAgent(db, { id: "sentinel-omnislash", worktree: "/r/omnislash", status: "planning", launcher: "t3", sessionId: "sentinel-thread-1", ttlS: 900 });
  await openRunsOnSeats(db);
  fakeGit();
  return { dbPath, db, id };
}

const noteErrorOf = (db: Db, id: number) => (db.query("SELECT note_error FROM spinoff WHERE id = ?").get(id) as { note_error: string | null }).note_error;
const handoffsStored = (db: Db) => (db.query("SELECT count(*) AS n FROM role_message WHERE kind = 'handoff'").get() as { n: number }).n;

describe("ob spinoff handoff sends a user's note to the dispatcher's thread", () => {
  test("alice's row goes to alice's thread with bob's row present, and the team inbox is never written", async () => {
    const { dbPath, db, id } = await seed({ by: "alice", thread: "thread-a" });
    const fake = seamOf();
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(dbPath, ["spinoff", "handoff", "501", "--ci-unchecked", "test"]);
    expect(res.code, res.err).toBe(0);
    expect(fake.sends.map((s) => s.threadId)).toEqual(["thread-a"]);
    expect(handoffsStored(db)).toBe(0);
    expect(noteErrorOf(db, id)).toBeNull();
  });

  test("a send that fails twice is recorded on the row", async () => {
    const { dbPath, db, id } = await seed({ by: "alice", thread: "thread-a" });
    const fake = seamOf(2);
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(dbPath, ["spinoff", "handoff", "501", "--ci-unchecked", "test"]);
    expect(res.code).toBe(1);
    expect(fake.sends.map((s) => s.threadId)).toEqual(["thread-a", "thread-a"]);
    expect(noteErrorOf(db, id)).toContain("thread-a");
    expect(handoffsStored(db)).toBe(0);
  });

  test("a user's row with no thread records the failure and sends nothing, not even to the sentinel", async () => {
    const { dbPath, db, id } = await seed({ by: "alice", thread: null });
    const fake = seamOf();
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(dbPath, ["spinoff", "handoff", "501", "--ci-unchecked", "test"]);
    expect(res.code).toBe(1);
    expect(fake.sends).toEqual([]);
    expect(noteErrorOf(db, id)).toContain("no dispatcher thread");
    expect(handoffsStored(db)).toBe(0);
  });

  test("an owner's row still goes to the team's sentinel", async () => {
    const { dbPath, db, id } = await seed({ by: null, thread: "thread-o" });
    const fake = seamOf();
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(dbPath, ["spinoff", "handoff", "501", "--ci-unchecked", "test"]);
    expect(res.code, res.err).toBe(0);
    expect(res.out).toContain("omnislash sentinel");
    expect(fake.sends.map((s) => s.threadId)).toEqual(["sentinel-thread-1"]);
    expect(handoffsStored(db)).toBe(1);
    expect(noteErrorOf(db, id)).toBeNull();
  });
});

test("local catch-up only reads open headers and rechecks the binding before placing an idle build", async () => {
  const { dbPath, db, id } = await seed({ by: null, thread: null });
  const fake = installFakeT3(["/src/app"]);
  restores.push(fake.restore);
  const { threadId } = await fake.seam.launch({
    title: "unrelated", modelSelection: { instanceId: "fake", model: "example" }, clientRequestId: clientRequestIdFor(id),
  });
  db.query("UPDATE spinoff SET repo = 'omnislash', t3_host = ?, t3_thread_id = ? WHERE id = ?").run(t3BaseUrl(), threadId, id);
  const thread = fake.threads[0]!;
  thread.status = "idle";
  thread.activeRunId = null;
  const apply = ["t3", "team", "group-open", "omnislash"];
  const preview = ["t3", "team", "show", "omnislash", "--preview-groups"];
  const list = fake.seam.list;
  const read = fake.seam.read;
  const headers: string[] = [];
  fake.seam.read = async (key, options) => {
    headers.push(key);
    expect(options?.afterPosition).toBeGreaterThan(0);
    return read(key, options);
  };
  expect((await runCli(dbPath, preview)).out).toContain(threadId + "  eligible");
  expect(fake.groups).toHaveLength(0);
  for (const field of ["settled", "archived"] as const) {
    thread[field] = true;
    expect((await runCli(dbPath, apply)).out).toContain("not listed as open");
    thread[field] = false;
  }
  expect(headers).toEqual([threadId]);
  for (const change of [{ settled: true }, { archived: true }, { group: { id: "custom", name: "Custom" } }, { readOnly: true }]) {
    fake.seam.list = async opts => {
      const page = await list(opts);
      Object.assign(thread, change);
      return page;
    };
    expect((await runCli(dbPath, apply)).out).toContain(threadId + "  skipped");
    Object.assign(thread, { archived: false, settled: false, group: null, readOnly: false });
  }
  fake.seam.list = async opts => {
    db.query("UPDATE spinoff SET t3_host = 'https://other.invalid' WHERE id = ?").run(id);
    return list(opts);
  };
  expect((await runCli(dbPath, apply)).out).toContain("ownership changed");
  db.query("UPDATE spinoff SET t3_host = ? WHERE id = ?").run(t3BaseUrl(), id);
  expect(fake.groups).toHaveLength(0);
  fake.seam.list = list;
  expect((await runCli(dbPath, apply)).out).toContain(threadId + "  placed");
  expect((await runCli(dbPath, apply)).out).toContain("already grouped");
  expect(fake.groups).toHaveLength(1);
  expect(fake.launches).toHaveLength(1);
});
