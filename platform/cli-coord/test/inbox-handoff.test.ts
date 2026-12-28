// A builder's handoff stores its readying note in the target role's inbox (kind `handoff`), then delivers it into
// that role's run, starting one when none is open (OS-56). An inbox that cannot be written (an older server answering
// 404) never stops the note: it goes to the seat thread as it did before.
//
// The same fakes the team-handoff tests use: a fake T3 seam that records every send, a git stub, and a throwaway
// SQLite store. Over the API, the CLI's requests go through `createObApi` on that same store, in process.
import { liveRead, openRunsOnSeats } from "../../../apps/cli/test/role-run-fixture.ts";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, addProject } from "../../../apps/cli/test/helpers.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { T3Error, type T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { __setReadyNoteRetryMs, __setT3Seam, isReadyingNoteFor, worktreeRepoOf, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { sendRoleMessage, type RoleMessage } from "../../../apps/cli/src/inbox.ts";
import { registerAgent } from "../src/agent.ts";
import { addTags, createItem, getItem, getTags, removeTags } from "../../../apps/cli/src/items.ts";
import { enqueueSpinoff, getSpinoffRow, markSpinoffReady } from "../src/commands/spinoff.ts";
import { __setSh } from "./sh-no-pr.ts";

const restores: Array<() => void> = [];
let restoreRetry: () => void = () => {};
beforeAll(() => {
  restoreRetry = __setReadyNoteRetryMs(0);
});
afterAll(() => restoreRetry());
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

function fakeSeam(): { seam: T3Seam; sends: T3SendInput[] } {
  const sends: T3SendInput[] = [];
  const seam = {
    send: async (input: T3SendInput) => {
      sends.push(input);
    },
    read: liveRead,
    queue: async () => ({ items: [], complete: true }),
    settle: async () => {},
    wait: async () => ({ runId: null, status: "idle", timedOut: false }),
  } as unknown as T3Seam;
  return { seam, sends };
}

const HEAD = "abc1234def";

function fakeGit(): void {
  restores.push(
    __setSh((cmd) => {
      const line = cmd.join(" ");
      if (line.includes("status --porcelain")) return { ok: true, err: "", out: "" };
      if (line.includes("rev-list --count")) return { ok: true, err: "", out: "2\n" };
      if (line.includes("log --format=%B")) return { ok: true, err: "", out: "feat(x): y\n\nState: landable\n" };
      if (line.includes("rev-parse")) return { ok: true, err: "", out: `${HEAD}\n` };
      return { ok: true, err: "", out: "" };
    }),
  );
}

const REPO = "/r/personal";
/** The checkout a started run opens in: the cwd's repo, as `ob role start` resolves it. */
const CWD_REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());

/** Project `pixelslash` in team `slash` (sentinel thread bound), one item in it, and a launched t3 row for it. */
async function seed(opts: { run?: boolean } = {}): Promise<{ dbPath: string; ref: string; rowId: number; db: ReturnType<typeof openDb> }> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  expect((await addProject((a) => runCli(dbPath, a), "pixelslash", "--kind", "side", "--team", "slash")).code).toBe(0);
  const itemId = await createItem(db, { type: "task", title: "a team ticket", projectId: "pixelslash" });
  const ref = (await getItem(db, itemId))!.ref ?? itemId;
  const wt = mkdtempSync(join(tmpdir(), "ob-wt-inbox-"));
  restores.push(() => rmSync(wt, { recursive: true, force: true }));
  const { row } = await enqueueSpinoff(db, { ticketRef: ref, repo: REPO, branch: "b", mode: "interactive", brief: "inbox", worktree: wt });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = ?, worktree = ?, launcher = 't3', t3_thread_id = ?, base_sha = ? WHERE id = ?").run(
    ref,
    wt,
    "builder-thread-1",
    "base123",
    row.id,
  );
  await registerAgent(db, { id: ref, ticket: ref, branch: "b", worktree: wt, status: "readying", note: "gate green", ttlS: 900 });
  await registerAgent(db, { id: "sentinel-slash", worktree: REPO, status: "planning", launcher: "t3", sessionId: "slash-sentinel-thread", ttlS: 900 });
  if (opts.run !== false) await openRunsOnSeats(db);
  return { dbPath, ref, rowId: row.id, db };
}

function messages(db: ReturnType<typeof openDb>): RoleMessage[] {
  return db.query("SELECT * FROM role_message ORDER BY id").all() as RoleMessage[];
}

describe("ob spinoff handoff stores its note in the role's inbox and delivers it", () => {
  test("a handoff run twice on one commit writes one handoff row and queues it into the open run once", async () => {
    fakeGit();
    const { dbPath, ref, db } = await seed();
    const fake = fakeSeam();
    restores.push(__setT3Seam(fake.seam));
    const first = await runCli(dbPath, ["spinoff", "handoff", ref, "--ci-unchecked", "test"]);
    expect(first.code).toBe(0);
    const second = await runCli(dbPath, ["spinoff", "handoff", ref, "--ci-unchecked", "test"]);
    expect(second.code).toBe(0);
    expect(second.err).not.toContain("inbox:");
    expect(second.out).toContain("nothing unread to deliver; this handoff was already given to its run");
    expect(fake.sends.map((s) => [s.threadId, s.mode, s.clientRequestId])).toEqual([["slash-sentinel-thread", "queue", "ob-role-msg-slash-sentinel-thread-1"]]);
    const rows = messages(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ team: "slash", role: "sentinel", kind: "handoff", ref, from_actor: ref, read_by: "role-run-1" });
    expect(rows[0]!.client_key).toStartWith("ob-ready-");
    expect(fake.sends[0]!.message).toContain(rows[0]!.body);
    // The note's own first line leads, so `ob close` still finds and withdraws it once the ticket lands (1205).
    expect(isReadyingNoteFor(fake.sends[0]!.message, ref)).toBe(true);
  });

  test("with no open run, a handoff starts the sentinel's run whose brief lists it; a second handoff sends nothing new", async () => {
    fakeGit();
    const { dbPath, ref, db } = await seed({ run: false });
    const t3 = installFakeT3([CWD_REPO]);
    restores.push(t3.restore);
    const first = await runCli(dbPath, ["spinoff", "handoff", ref, "--ci-unchecked", "test"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toContain("slash sentinel: run 1 opened, thread t3-1, with 1 message in its start brief, marked read by role-run-1");
    expect(t3.launches).toHaveLength(1);
    expect(t3.launches[0]!.title).toContain("sentinel");
    expect(t3.launches[0]!.message!.split("\n")[0]).toBe("/ob-sentinel");
    expect(t3.launches[0]!.message).toContain(`#1 from ${ref} (handoff)`);
    expect(messages(db)[0]).toMatchObject({ role: "sentinel", read_by: "role-run-1" });
    const second = await runCli(dbPath, ["spinoff", "handoff", ref, "--ci-unchecked", "test"]);
    expect(second.code).toBe(0);
    expect(t3.launches).toHaveLength(1);
    expect(t3.sends).toHaveLength(0);
    expect(messages(db)).toHaveLength(1);
  });
});

describe("ob spinoff handoff over the API", () => {
  const BASE = "https://ob.example.test";
  const TOKEN = "test-token-do-not-log";

  /** The CLI's requests through the real server on the seeded store; `inbox404` answers 404 on the inbox route. */
  function api(db: ReturnType<typeof openDb>, inbox404: boolean) {
    const obApi = createObApi({
      store: async () => sqliteStoreFor(db),
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
    });
    const transport: ApiTransport = async (req) => {
      if (inbox404 && /\/teams\/[^/]+\/inbox/.test(req.url)) {
        return { status: 404, body: JSON.stringify({ error: { code: "not_found", message: "no such route" } }) };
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
    return { api: { base: BASE, token: TOKEN, transport } };
  }

  const claims = "claims-review: 0 cut, 0 open";
  async function spike() {
    fakeGit();
    const seeded = await seed({ run: false });
    const { db, ref } = seeded;
    const item = (await getItem(db, ref))!;
    await addTags(db, item.id, ["spike"]);
    await registerAgent(db, { id: "architect-slash", worktree: REPO, status: "planning", launcher: "t3", sessionId: "architect-thread", ttlS: 900 });
    await openRunsOnSeats(db);
    const fake = fakeSeam();
    restores.push(__setT3Seam(fake.seam));
    return { ...seeded, item, fake, args: ["spinoff", "handoff", ref, "--note", claims] };
  }

  test("failed storage, offline replay and feedback use one inbox key per answer across API and local restarts", async () => {
    const { db, dbPath, rowId, item, fake, args } = await spike();
    db.query("UPDATE spinoff SET dispatched_by = 'another', dispatcher_thread_id = 'wrong' WHERE id = ?").run(rowId);
    const failure = await runCli(freshDbPath(), args, api(db, true));
    expect(failure.code).toBe(1);
    expect(failure.err).toContain("architect inbox did not take it");
    expect(messages(db)).toHaveLength(0);
    fake.seam.read = async () => { throw new T3Error("refused", "gone", undefined, "thread_not_found"); };
    for (let i = 0; i < 2; i++) {
      const res = await runCli(dbPath, args);
      expect(res.code, res.err).toBe(0);
    }
    expect(fake.sends).toHaveLength(0);
    expect(messages(db)).toHaveLength(1);
    const first = messages(db)[0]!;
    expect(first).toMatchObject({ team: "slash", role: "architect", read_at: null });
    expect(first.client_key).toMatch(new RegExp(`^ob-spike-answer-v1-${rowId}-[0-9]+$`));
    fake.seam.read = liveRead;
    db.close();
    const reopened = openDb(dbPath);
    const retry = await runCli(freshDbPath(), args, api(reopened, false));
    expect(retry.code, retry.err).toBe(0);
    expect(messages(reopened)[0]!.read_at).not.toBeNull();
    expect((await runCli(dbPath, args)).code).toBe(0);
    expect(messages(reopened)).toHaveLength(1);
    await removeTags(reopened, item.id, ["needs-owner"]);
    expect((await runCli(dbPath, args)).code).toBe(0);
    expect(messages(reopened)).toHaveLength(2);
    expect(messages(reopened)[1]!.client_key).not.toBe(first.client_key);
    expect(fake.sends.map((m) => m.threadId)).toEqual(["architect-thread", "architect-thread"]);
    reopened.close();
  });

  test("restoring a stale approval hold protects the same-commit revision after restart", async () => {
    const { db, dbPath, ref, item, fake, args } = await spike();
    expect((await runCli(dbPath, args)).code).toBe(0);
    const original = messages(db)[0]!.client_key;
    expect((await runCli(dbPath, ["untag", ref, "needs-owner", "for-owner"])).code).toBe(0);
    // A report conflict voids approval. Restore the hold before returning the work.
    expect((await runCli(dbPath, ["tag", ref, "for-owner"])).code).toBe(0);
    db.close();
    const reopened = openDb(dbPath);
    try {
      expect((await runCli(dbPath, ["close", ref])).err).toContain("--owner-yes");
      const revision = [...args.slice(0, -1), `Revised findings; ${claims}`];
      expect((await runCli(dbPath, revision)).code).toBe(0);
      expect((await runCli(dbPath, revision)).code).toBe(0);
      expect(await getTags(reopened, item.id)).toEqual(expect.arrayContaining(["for-owner", "needs-owner"]));
      const answers = messages(reopened);
      expect(answers).toHaveLength(2);
      expect(answers[1]!.client_key).not.toBe(original);
      expect(fake.sends.map((send) => send.threadId)).toEqual(["architect-thread", "architect-thread"]);
      expect((await runCli(dbPath, ["close", ref])).code).toBe(1);
    } finally {
      reopened.close();
    }
  });

  test("two clients share a review revision, failed writes roll back and completed reviews stay closed", async () => {
    const { db, dbPath, rowId, item } = await spike();
    const row = (await getSpinoffRow(db, rowId))!;
    const submit = (client: typeof db) => markSpinoffReady(client, row, { note: claims });
    db.exec("CREATE TRIGGER fail_note BEFORE UPDATE OF body ON item BEGIN SELECT RAISE(ABORT, 'note failed'); END");
    await expect(submit(db)).rejects.toThrow("note failed");
    expect(await getTags(db, item.id)).toEqual(["spike"]);
    db.exec("DROP TRIGGER fail_note");
    const other = openDb(dbPath);
    other.exec("PRAGMA busy_timeout = 1");
    db.exec("PRAGMA busy_timeout = 1");
    const results = await Promise.all([submit(db), submit(other), submit(db)]);
    expect(results[0]!.answer?.team).toBe("slash");
    expect(results.map((r) => r.answer)).toEqual(Array(3).fill(results[0]!.answer));
    expect(db.query("SELECT id FROM event WHERE type = 'spike_answer'").all()).toHaveLength(1);
    await removeTags(db, item.id, ["needs-owner", "for-owner"]);
    await expect(submit(other)).rejects.toThrow("already ended");
    other.close();
  });

  test("a review cannot return an id from an unrelated transaction that rolls back", async () => {
    const { db, rowId, item } = await spike();
    const store = sqliteStoreFor(db);
    const row = (await getSpinoffRow(store, rowId))!;
    const submit = () => markSpinoffReady(store, row, { note: claims });
    let resolve!: () => void;
    const hold = new Promise<void>((done) => { resolve = done; });
    const unrelated = store.txn("unrelated", async () => {
      await hold;
      throw new Error("rolled back");
    });
    try {
      await expect(submit()).rejects.toThrow("retry the spike handoff");
    } finally {
      resolve();
      await expect(unrelated).rejects.toThrow("rolled back");
    }
    expect(messages(db)).toHaveLength(0);
    expect(await getTags(db, item.id)).toEqual(["spike"]);
    expect((await submit()).answer?.team).toBe("slash");
  });

  test("a repeat report stays on the trail without opening another review", async () => {
    const { db, dbPath, item, args } = await spike();
    expect((await runCli(dbPath, args)).code).toBe(0);
    const revised = "another detail; claims-review: 1 cut, 0 open";
    expect((await runCli(dbPath, [...args.slice(0, -1), revised])).code).toBe(0);
    expect((await decisionsForItem(db, item.id)).map((d) => d.note)).toContain(revised);
    expect(messages(db)).toHaveLength(1);
  });

  test("a legacy waiting answer stays in the sentinel inbox on replay", async () => {
    const { db, dbPath, item, fake, args } = await spike();
    await addTags(db, item.id, ["needs-owner", "for-owner"]);
    expect((await runCli(freshDbPath(), args, api(db, false))).code).toBe(0);
    expect((await runCli(dbPath, args)).code).toBe(0);
    expect(messages(db).map((m) => m.role)).toEqual(["sentinel"]);
    expect(fake.sends.map((m) => m.threadId)).toEqual(["slash-sentinel-thread"]);
  });

  test("an inbox key already stored for another recipient cannot count as successful delivery", async () => {
    const { db, rowId, ref, args, fake } = await spike();
    const row = (await getSpinoffRow(db, rowId))!;
    const { answer } = await markSpinoffReady(db, row, { note: claims });
    await sendRoleMessage(db, {
      team: "slash", role: "sentinel", kind: "handoff", from: ref, ref, body: "different recipient",
      clientKey: `ob-spike-answer-v1-${rowId}-${answer!.id}`,
    });
    const retry = await runCli(freshDbPath(), args, api(db, false));
    expect(retry.code).toBe(1);
    expect(retry.err).toContain("different recipient");
    expect(fake.sends).toHaveLength(0);
  });

  test("a project move cannot replay a stored answer into another team's run", async () => {
    const { db, dbPath, args, fake } = await spike();
    expect((await runCli(dbPath, args)).code).toBe(0);
    expect((await runCli(dbPath, ["t3", "team", "add", "other"])).code).toBe(0);
    db.exec("UPDATE project SET group_name = 'other'");
    const retry = await runCli(freshDbPath(), args, api(db, false));
    expect(retry.code).toBe(1);
    expect(retry.err).toContain("was reviewed for team slash; its project now belongs to other");
    expect(retry.err).not.toContain("retry the spike handoff");
    expect(messages(db).map((m) => m.team)).toEqual(["slash"]);
    expect(fake.sends.map((m) => m.threadId)).toEqual(["architect-thread"]);
  });

  test("missing project team refuses review without guessing a recipient", async () => {
    const { db, dbPath, args, fake } = await spike();
    db.exec("UPDATE project SET group_name = NULL");
    const result = await runCli(dbPath, args);
    expect(result.code).toBe(1);
    expect(result.err).toContain("no owning team");
    expect(messages(db)).toHaveLength(0);
    expect(fake.sends).toHaveLength(0);
  });

  test("a reviewed spike names the item even when its dispatch number differs and a second read fails", async () => {
    const { ref, rowId, db, fake, item } = await spike();
    db.query("UPDATE spinoff SET ticket_ref = '12345', item_id = ? WHERE id = ?").run(item.id, rowId);
    const deps = api(db, false);
    const send = deps.api.transport;
    let reads = 0;
    deps.api.transport = async (req) => {
      if (req.method === "GET" && req.url.includes(`/items/${item.id}`) && ++reads === 2) {
        return { status: 500, body: "item read failed" };
      }
      return send(req);
    };
    const res = await runCli(freshDbPath(), ["spinoff", "handoff", "12345", "--note", "claims-review: 0 cut, 0 open"], deps);
    expect(res.code, res.err).toBe(0);
    expect(res.out).toContain(`ob untag ${ref} needs-owner for-owner`);
    expect(fake.sends[0]!.message).toContain(`ob untag ${ref} needs-owner for-owner`);
  });

  test("a server with the inbox route stores one handoff row and queues it into the open run", async () => {
    fakeGit();
    const { ref, db } = await seed();
    const fake = fakeSeam();
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(freshDbPath(), ["spinoff", "handoff", ref, "--ci-unchecked", "test"], api(db, false));
    expect(res.err).not.toContain("inbox:");
    expect(res.code).toBe(0);
    expect(fake.sends.map((s) => [s.threadId, s.clientRequestId])).toEqual([["slash-sentinel-thread", "ob-role-msg-slash-sentinel-thread-1"]]);
    expect(messages(db).map((m) => [m.kind, m.role, m.ref, m.read_by])).toEqual([["handoff", "sentinel", ref, "role-run-1"]]);
  });

  test("with no open run, a handoff over the API starts the sentinel's run; a second sends nothing new", async () => {
    fakeGit();
    const { ref, db } = await seed({ run: false });
    const t3 = installFakeT3([CWD_REPO]);
    restores.push(t3.restore);
    const deps = api(db, false);
    const first = await runCli(freshDbPath(), ["spinoff", "handoff", ref, "--ci-unchecked", "test"], deps);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(t3.launches).toHaveLength(1);
    expect(messages(db)[0]).toMatchObject({ read_by: "role-run-1" });
    expect((await runCli(freshDbPath(), ["spinoff", "handoff", ref, "--ci-unchecked", "test"], deps)).code).toBe(0);
    expect(t3.launches).toHaveLength(1);
    expect(t3.sends).toHaveLength(0);
  });

  test("a server that answers 404 on the inbox route fails the note by name, sends to no thread, and still stamps the row", async () => {
    fakeGit();
    const { ref, rowId, db } = await seed({ run: false });
    const fake = fakeSeam();
    restores.push(__setT3Seam(fake.seam));
    const res = await runCli(freshDbPath(), ["spinoff", "handoff", ref, "--ci-unchecked", "test"], api(db, true));
    expect(res.code).toBe(1);
    expect(res.err).toContain("the readying note for PS-1 was not delivered: the slash sentinel inbox did not take it"); // refs-allowed
    expect(fake.sends).toEqual([]);
    expect((await getSpinoffRow(db, rowId))!.status).toBe("ready-for-gate");
    expect(messages(db)).toHaveLength(0);
  });
});
