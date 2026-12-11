// A spike whose output waits on the owner's review (tagged needs-owner) is not closed through any door: the CLI
// close, `ob state <id> done`, `ob close --dry-run`, the API close (409) and the dashboard close all refuse it and
// change nothing. Once the owner's untag clears it, the close goes through and retires the row as a spike end.
// In-process only: a fresh SQLite file, a fake T3 seam, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { freshDbPath, omnislashTeamFor, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { asStore, openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { addTags, createItem, getItem, getTags } from "../../../apps/cli/src/items.ts";
import { __setT3Seam, isReadyingNoteFor, spikeAnsweredNote, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { listRoleMessages, sendRoleMessage } from "../../../apps/cli/src/inbox.ts";
import { applyItemTransition } from "../../dashboard-kit/src/server/item-transition.ts";
import { enqueueSpinoff, getSpinoffRow } from "../src/commands/spinoff.ts";
import { ownerReviewClearCommand, spikeAwaitsOwner, spikeOwnerReviewRefusal, spikeWantsOwnerReview } from "../src/spinoff-spike.ts";

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";
const paths: string[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
  for (const p of paths.splice(0)) for (const f of [p, `${p}-wal`, `${p}-shm`]) rmSync(f, { force: true });
});

function fakeT3(): void {
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not used on the close path`);
  };
  restores.push(
    __setT3Seam({
      projects: unused("projects") as T3Seam["projects"],
      interrupt: async () => {},
      capabilities: unused("capabilities") as T3Seam["capabilities"],
      list: unused("list") as T3Seam["list"],
      read: unused("read") as T3Seam["read"],
      launch: unused("launch") as T3Seam["launch"],
      rename: unused("rename") as T3Seam["rename"],
      settle: async () => {},
      send: async () => {},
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
async function seed(tags: string[] = ["needs-owner", "for-owner"]): Promise<{ dbPath: string; id: string; ref: string; rowId: number }> {
  const dbPath = freshDbPath();
  paths.push(dbPath);
  const db = openDb(dbPath, { create: true });
  const id = await createItem(db, { type: "task", title: "spike: a report for the owner" });
  await addTags(db, id, ["spike", ...tags]);
  const { row } = await enqueueSpinoff(db, { ticketRef: id, repo: "/r/omnislash", branch: `spike-${id}`, mode: "interactive", brief: "b" });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = ?, item_id = ? WHERE id = ?").run(id, id, row.id);
  omnislashTeamFor(db);
  const ref = (await getItem(db, id))!.ref ?? id;
  db.close();
  fakeT3();
  return { dbPath, id, ref, rowId: row.id };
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

describe("the owner-review rules", () => {
  test("only a spike tagged for-owner asks for a review; a spike tagged needs-owner waits on one", () => {
    expect(spikeWantsOwnerReview(["spike", "for-owner"])).toBe(true);
    expect(spikeWantsOwnerReview(["spike"])).toBe(false);
    expect(spikeWantsOwnerReview(["for-owner"])).toBe(false);
    expect(spikeAwaitsOwner(["spike", "needs-owner"])).toBe(true);
    expect(spikeAwaitsOwner(["needs-owner"])).toBe(false);
    expect(spikeOwnerReviewRefusal("APP-12")).toContain(ownerReviewClearCommand("APP-12"));
    expect(ownerReviewClearCommand("APP-12")).toBe("ob untag APP-12 needs-owner for-owner");
  });

  test("the note for an owner-review spike leaves out the close and still opens as a spike note", () => {
    const facts = { ticket: "APP-12", branch: "app-12", worktree: "/wt/app-12", rowId: 3, composedAt: "2026-12-11T00:00:00Z" };
    const held = spikeAnsweredNote({ ...facts, ownerReview: true });
    expect(held).not.toContain("ob close APP-12");
    expect(held).toContain("do not close it");
    expect(held).toContain("waits on the owner's review");
    expect(held).toContain("ob untag APP-12 needs-owner for-owner");
    expect(isReadyingNoteFor(held, "APP-12")).toBe(true);
    expect(spikeAnsweredNote(facts)).toContain("ob close APP-12");
  });
});

describe("a spike waiting on the owner's review is not closed", () => {
  test("ob close exits 1, names the untag command, and changes nothing", async () => {
    const { dbPath, id, ref, rowId } = await seed();
    const res = await runCli(dbPath, ["close", id]);
    expect(res.code).toBe(1);
    expect(res.err).toContain(`ob untag ${ref} needs-owner for-owner`);
    expect(await itemStatus(dbPath, id)).not.toBe("done");
    expect((await rowStatus(dbPath, rowId)).status).toBe("launched");
  });

  test("a needs-owner tag added by hand, with no for-owner, is refused the same way", async () => {
    const { dbPath, id, rowId } = await seed(["needs-owner"]);
    const res = await runCli(dbPath, ["close", id]);
    expect(res.code).toBe(1);
    expect(res.err).toContain("waiting on the owner's review");
    expect((await rowStatus(dbPath, rowId)).status).toBe("launched");
  });

  test("ob state <id> done and ob close --dry-run refuse too", async () => {
    const { dbPath, id } = await seed();
    const state = await runCli(dbPath, ["state", id, "done"]);
    expect(state.code).toBe(1);
    expect(state.err).toContain("needs-owner for-owner");
    for (const argv of [["close", id, "--dry-run"], ["state", id, "done", "--dry-run"]]) {
      const dry = await runCli(dbPath, argv);
      expect(dry.code).toBe(1);
      expect(dry.err).toContain("needs-owner for-owner");
    }
    expect(await itemStatus(dbPath, id)).not.toBe("done");
  });

  test("a refused close leaves the queued spike answered note in the inbox", async () => {
    const { dbPath, id } = await seed();
    const db = openDb(dbPath);
    const note = spikeAnsweredNote({ ticket: id, branch: "b", worktree: "/wt", rowId: 1, composedAt: "now", ownerReview: true });
    await sendRoleMessage(db, { team: "omnislash", role: "sentinel", from: id, kind: "handoff", ref: id, body: note });
    db.close();
    expect((await runCli(dbPath, ["close", id])).code).toBe(1);
    const after = openDb(dbPath);
    const unread = await listRoleMessages(after, "omnislash", "sentinel");
    after.close();
    expect(unread.map((m) => m.ref)).toContain(id);
  });

  test("the API close answers 409 refused with the untag command", async () => {
    const { dbPath, id, ref, rowId } = await seed();
    const store: Store = await openStore({ kind: "sqlite", path: dbPath });
    const api = createObApi({ store: async () => store, token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }) });
    const res = await api(
      new Request(`${BASE}${OB_API_PREFIX}/items/${id}/close`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ github: false }),
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.text()).toContain(`ob untag ${ref} needs-owner for-owner`);
    expect((await getItem(store, id))!.status).not.toBe("done");
    expect((await getSpinoffRow(store, rowId))!.status).toBe("launched");
  });

  test("the dashboard close and move to done refuse", async () => {
    const { dbPath, id } = await seed();
    const db = openDb(dbPath);
    try {
      await expect(applyItemTransition(asStore(db), { id, action: "close" })).rejects.toThrow("needs-owner for-owner");
      await expect(applyItemTransition(asStore(db), { id, action: "move", to: "done" })).rejects.toThrow("needs-owner for-owner");
      expect((await getItem(db, id))!.status).not.toBe("done");
    } finally {
      db.close();
    }
  });

  test("after the owner's untag the close goes through and retires the row as a spike end", async () => {
    const { dbPath, id, rowId } = await seed();
    const untag = await runCli(dbPath, ["untag", id, "needs-owner", "for-owner"]);
    expect(untag.code).toBe(0);
    const db = openDb(dbPath);
    expect(await getTags(db, id)).toEqual(["spike"]);
    db.close();
    const res = await runCli(dbPath, ["close", id, "--note", "accepted"]);
    expect(res.code).toBe(0);
    const row = await rowStatus(dbPath, rowId);
    expect(row.status).toBe("failed");
    expect(row.error).toStartWith("spike:");
  });
});
