import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
// In-process only: a fresh SQLite file, a fake T3 seam, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { freshDbPath, omnislashTeamFor, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { asStore, openStore } from "../../../apps/cli/src/db/store.ts";
import { addTags, removeTags, createItem, getItem, getTags } from "../../../apps/cli/src/items.ts";
import { __setT3Seam, spikeAnsweredNote, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { listRoleMessages, sendRoleMessage } from "../../../apps/cli/src/inbox.ts";
import { applyItemTransition } from "../../dashboard-kit/src/server/item-transition.ts";
import { enqueueSpinoff, getSpinoffRow, landSpinoff } from "../src/commands/spinoff.ts";

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";
const paths: string[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
  for (const p of paths.splice(0)) for (const f of [p, `${p}-wal`, `${p}-shm`]) rmSync(f, { force: true });
});

const threadCalls: string[] = [];
function fakeT3(): void {
  threadCalls.length = 0;
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not used on the close path`);
  };
  restores.push(
    __setT3Seam({
      projects: unused("projects") as T3Seam["projects"],
      interrupt: async () => { threadCalls.push("interrupt"); },
      capabilities: unused("capabilities") as T3Seam["capabilities"],
      list: unused("list") as T3Seam["list"],
      read: unused("read") as T3Seam["read"],
      launch: unused("launch") as T3Seam["launch"],
      rename: unused("rename") as T3Seam["rename"],
      settle: async () => { threadCalls.push("settle"); },
      send: async () => { threadCalls.push("send"); },
      wait: async () => ({ runId: null, status: "idle", timedOut: false }) as never,
      queue: async () => ({ items: [], complete: true }),
      pin: async () => {},
      unpin: async () => {},
      disableAutoSettle: async () => {},
      queueCancel: async () => {},
    }),
  );
}

/** A launched spike row on a ticket tagged `spike` plus `tags`. */
async function seed(tags: string[] = ["needs-owner", "for-owner"], dispatched = true): Promise<{ dbPath: string; id: string; ref: string; rowId: number }> {
  const dbPath = freshDbPath();
  paths.push(dbPath);
  const db = openDb(dbPath, { create: true });
  const id = await createItem(db, { type: "task", title: "spike: a report for the owner" });
  await addTags(db, id, ["spike", ...tags]);
  let rowId = 0;
  if (dispatched) {
    const { row } = await enqueueSpinoff(db, { ticketRef: id, repo: "/r/omnislash", branch: `spike-${id}`, mode: "interactive", brief: "b" });
    db.query("UPDATE spinoff SET status = 'launched', launcher = 't3', t3_thread_id = 'test-thread', agent_id = ?, item_id = ? WHERE id = ?").run(id, id, row.id);
    rowId = row.id;
  }
  omnislashTeamFor(db);
  const ref = (await getItem(db, id))!.ref ?? id;
  db.close();
  fakeT3();
  return { dbPath, id, ref, rowId };
}

const rowStatus = async (dbPath: string, rowId: number) => {
  const db = openDb(dbPath);
  try {
    return (await getSpinoffRow(db, rowId))!;
  } finally {
    db.close();
  }
};
const itemStatus = async (dbPath: string, id: string) => {
  const db = openDb(dbPath);
  try {
    return (await getItem(db, id))!.status;
  } finally {
    db.close();
  }
};

describe("a spike needs the owner’s explicit close", () => {
  for (const path of ["close", "state", "triage", "api-close", "api-state", "api-triage", "transition", "dashboard-close", "dashboard-move"]) {
    test.each(["undispatched", "building", "review", "cleared", "ordinary"])(path + " with %s", async (phase) => {
      const { dbPath, id, rowId } = await seed(phase === "building" ? [] : undefined, phase !== "undispatched");
      const db = openDb(dbPath);
      try {
        if (phase === "cleared") await removeTags(db, id, ["needs-owner", "for-owner"]);
        const ordinary = phase === "ordinary";
        if (ordinary) await removeTags(db, id, ["spike"]);
        const store = asStore(db);
        const api = createObApi({ store: async () => store, token: () => ({ token: TOKEN, path: "/unused", reason: null, message: null }) });
        const dashboard = path.startsWith("dashboard");
        const run = async (yes: boolean) => {
          if (dashboard) {
            await applyItemTransition(store, { id, action: path === "dashboard-close" ? "close" : "move", to: "done" });
            return;
          }
          if (path === "transition") {
            const res = await api(new Request(`${BASE}${OB_API_PREFIX}/items/${id}/transition`, {
              method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
              body: JSON.stringify({ action: "close", note: "answer", owner_yes: yes || undefined }),
            }));
            expect(res.status).toBe(yes || ordinary ? 200 : 409);
            if (!yes && !ordinary) expect(await res.text()).toContain("--owner-yes");
            return;
          }
          const args = path.endsWith("state") ? ["state", id, "done"] : path.endsWith("triage") ? ["triage", "reject", id] : ["close", id];
          const result = await runCli(dbPath, [...args, "--note", "answer", ...(yes ? ["--owner-yes"] : [])], path.startsWith("api") ? {
            api: { base: BASE, token: TOKEN, transport: async (req) => {
              const res = await api(new Request(req.url, req));
              return { status: res.status, body: await res.text() };
            } },
          } : {});
          expect(result.code).toBe(yes || ordinary ? 0 : 1);
          if (!yes && !ordinary) expect(result.err).toContain("--owner-yes");
        };
        const snapshot = async () => [await getItem(db, id), await getTags(db, id), await getSpinoffRow(db, rowId), await decisionsForItem(db, id)];
        if (!ordinary && !dashboard) {
          const before = await snapshot();
          await run(false);
          expect(await snapshot()).toEqual(before);
          expect(threadCalls).toEqual([]);
        }
        await run(!ordinary);
        expect((await getItem(db, id))?.status).toBe("done");
        const notes = (await decisionsForItem(db, id)).map((d) => d.note);
        if (ordinary) {
          expect(notes.some((n) => n?.includes("owner's close"))).toBe(false);
          expect((await getSpinoffRow(db, rowId))?.status).toBe("merged");
          return;
        }
        expect(await getTags(db, id)).toEqual(["spike"]);
        expect(notes).toContain(`the owner's close was given (${dashboard ? "dashboard" : "--owner-yes"})`);
        if (!dashboard) expect(notes).toContain("answer");
        if (rowId) expect(await getSpinoffRow(db, rowId)).toMatchObject({ status: "failed", error: dashboard ? "spike: closed with no note" : "spike: answer" });
      } finally {
        db.close();
      }
    });
  }

  test("repeat close adds nothing, reopening requires a fresh instruction", async () => {
    const { dbPath, id } = await seed();
    const db = openDb(dbPath);
    try {
      expect((await runCli(dbPath, ["close", id, "--owner-yes"])).code).toBe(0);
      const before = await decisionsForItem(db, id);
      expect((await runCli(dbPath, ["close", id])).code).toBe(0);
      expect(await decisionsForItem(db, id)).toEqual(before);
      expect((await runCli(dbPath, ["reopen", id])).code).toBe(0);
      expect((await runCli(dbPath, ["close", id])).err).toContain("--owner-yes");
    } finally {
      db.close();
    }
  });

  test.each(["local", "api"].flatMap((mode) => ["launched", "ready-for-gate"].map((status) => ({ mode, status }))))(
    "$mode abandon requires explicit permission before touching a $status spike", async ({ mode, status }) => {
      const { dbPath, id, rowId } = await seed([]);
      const db = openDb(dbPath);
      try {
        const api = createObApi({ store: async () => asStore(db), token: () => ({ token: TOKEN, path: "/unused", reason: null, message: null }) });
        db.query("UPDATE spinoff SET status = ? WHERE id = ?").run(status, rowId);
        const abandon = (...flags: string[]) => runCli(dbPath, ["spinoff", "abandon", String(rowId), ...flags], mode === "local" ? {} : {
          api: { base: BASE, token: TOKEN, transport: async (req) => {
            const res = await api(new Request(req.url, req));
            return { status: res.status, body: await res.text() };
          } },
        });
        const before = await getSpinoffRow(db, rowId);
        for (const flags of [[], ["--force"]]) {
          expect((await abandon(...flags)).err).toContain("--owner-yes");
          expect(await getSpinoffRow(db, rowId)).toEqual(before);
          expect(threadCalls).toEqual([]);
        }
        expect((await abandon("--force", "--owner-yes", "--note", "finished")).code).toBe(0);
        expect(threadCalls).toEqual(["interrupt", "settle"]);
        expect((await getSpinoffRow(db, rowId))?.error).toBe("abandoned: the owner's close was given (--owner-yes): finished");
        expect((await getItem(db, id))?.status).toBe("open");
      } finally {
        db.close();
      }
    },
  );

  test("local dry runs refuse the same close", async () => {
    const { dbPath, id, ref } = await seed();
    for (const argv of [["close", id, "--dry-run"], ["state", id, "done", "--dry-run"]]) {
      const dry = await runCli(dbPath, argv);
      expect(dry.code).toBe(1);
      expect(dry.err).toContain(`ob close ${ref} --owner-yes`);
    }
    expect(await itemStatus(dbPath, id)).not.toBe("done");
  });

  test("a refused close leaves the queued spike answered note in the inbox", async () => {
    const { dbPath, id } = await seed();
    const db = openDb(dbPath);
    const note = spikeAnsweredNote({ ticket: id, branch: "b", worktree: "/wt", rowId: 1, composedAt: "now", ownerReview: id });
    await sendRoleMessage(db, { team: "omnislash", role: "sentinel", from: id, kind: "handoff", ref: id, body: note });
    db.close();
    expect((await runCli(dbPath, ["close", id])).code).toBe(1);
    const after = openDb(dbPath);
    const unread = await listRoleMessages(after, "omnislash", "sentinel");
    after.close();
    expect(unread.map((m) => m.ref)).toContain(id);
  });

  test.each(["open", "done"])("a direct land refuses a %s spike", async (status) => {
    const { dbPath, rowId, id } = await seed([]);
    const db = openDb(dbPath);
    try {
      db.query("UPDATE item SET status = ? WHERE id = ?").run(status, id);
      db.query("UPDATE spinoff SET ticket_ref = '12345' WHERE id = ?").run(rowId);
      const usage = { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0 };
      await expect(landSpinoff(db, rowId, usage)).rejects.toThrow("cannot land");
      expect((await getSpinoffRow(db, rowId))?.status).toBe("launched");
    } finally {
      db.close();
    }
  });

  test.each(["local", "API"].flatMap((mode) => ["launched", "launching", "pending"].map((status) => ({ mode, status }))))(
    "$mode reconciliation preserves a held $status spike even with a stale done status",
    async ({ mode, status }) => {
      const { dbPath, id, rowId } = await seed(["for-owner"]);
      const db = openDb(dbPath);
      db.query("UPDATE item SET status = 'done' WHERE id = ?").run(id);
      db.query("UPDATE spinoff SET status = ?, request_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(status, rowId);
      db.close();
      const store = await openStore({ kind: "sqlite", path: dbPath });
      const api = createObApi({ store: async () => store, token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }) });
      const result = await runCli(dbPath, ["spinoff", "reconcile"], mode === "local" ? {} : {
        api: {
          base: BASE, token: TOKEN,
          transport: async (req) => {
            const res = await api(new Request(req.url, req));
            return { status: res.status, body: await res.text() };
          },
        },
      });
      expect(result.code).toBe(0);
      expect((await rowStatus(dbPath, rowId)).status).toBe(status);
    },
  );

});
