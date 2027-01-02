





















import { liveRead } from "../../../apps/cli/test/role-run-fixture.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { fakeRepoDir, freshDb, freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { T3Error } from "../../../apps/cli/src/t3/client.ts";
import { __setT3Seam, settleT3ThreadsForTicket, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { enqueueSpinoff } from "../src/commands/spinoff.ts";
import {
  collidingRefWarning,
  itemDispatchRefs,
  itemTicketPathRefs,
  rowItemId,
  ticketItemIdFor,
  ticketPathClaim,
} from "../src/spinoff-item.ts";

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

const TS = "2026-10-18T00:00:00.000Z";

/** An ob item with a chosen id — the two colliding mirrors are only reachable by id, so the ids are forced. */
function item(db: ReturnType<typeof freshDb>, id: string, title: string, body: string | null = null): void {
  db.query("INSERT INTO item (id, type, title, body, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(
    id,
    "task",
    title,
    body,
    "open",
    TS,
    TS,
  );
}

/** The strip ticket's ob mirror (1133 in the live store): its record names wayfinder ticket 1121. */
function stripMirror(db: ReturnType<typeof freshDb>): void {
  item(db, "1133", "S2 · the strip", "wayfinder/tickets/1121-strip-ob.md: the S2 half");
}

/** The readying-note ticket's ob mirror (1135 live): its record names wayfinder ticket 1133. */
function readyingMirror(db: ReturnType<typeof freshDb>): void {
  item(db, "1135", "The readying note", "wayfinder/tickets/1133-readying-note.md: readiness is announced on the architect thread");
}

/**
 * A dispatched row, forced into the shape a test needs: dispatched under `ref`, carrying `thread`, with the
 * recorded identity the caller names (null is the pre-0032 row, a value can be the WRONG one).
 */
async function dispatched(
  db: ReturnType<typeof freshDb>,
  row: { ref: string; thread: string | null; itemId?: string | null },
): Promise<number> {
  const created = await enqueueSpinoff(db, {
    ticketRef: row.ref,
    repo: "/r/repo",
    branch: row.ref.toLowerCase(),
    mode: "interactive",
    brief: "x",
    launcher: "t3",
  });
  db.query("UPDATE spinoff SET item_id = ?, t3_thread_id = ?, status = 'launched' WHERE id = ?").run(
    row.itemId ?? null,
    row.thread,
    created.row.id,
  );
  return created.row.id;
}

/** A T3 seam that records the sends and settles it is handed, and refuses anything else on these paths. */
function fakeSettle(threads: string[]): { settled: string[]; sends: string[] } {
  const settled: string[] = [];
  const sends: string[] = [];
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not used on the settle path`);
  };
  restores.push(
    __setT3Seam({
      projects: unused("projects") as T3Seam["projects"],
      interrupt: async () => {},
      capabilities: unused("capabilities") as T3Seam["capabilities"],
      list: unused("list") as T3Seam["list"],
      read: async (threadId) => {
        if (!threads.includes(threadId)) throw new Error("unknown thread");
        const page = await liveRead(threadId);
        page.thread.settled = threadId === "asleep";
        page.thread.archived = threadId === "archived";
        return page;
      },
      launch: unused("launch") as T3Seam["launch"],
      rename: unused("rename") as T3Seam["rename"],
      settle: async (threadId: string) => {
        if (!threads.includes(threadId)) throw new T3Error("refused", `t3_thread_organize: thread ${threadId} not found`);
        settled.push(threadId);
      },
      send: async (input: { threadId: string }) => {
        if (!threads.includes(input.threadId)) throw new T3Error("refused", `t3_thread_send: thread ${input.threadId} not found`);
        sends.push(input.threadId);
      },

      wait: async () => ({ runId: null, status: "idle", timedOut: false }) as never,

      queue: async () => ({ items: [], complete: true }),
      pin: async () => {},
      unpin: async () => {},
      disableAutoSettle: async () => {},
      queueCancel: async () => {},
    }),
  );
  return { settled, sends };
}

/** The threads a close settled, in the order the close reported them. */
async function settledBy(db: ReturnType<typeof freshDb>, itemId: string): Promise<string[]> {
  return (await settleT3ThreadsForTicket(db, itemId)).map((o) => o.threadId);
}

describe("the ref → item resolution, path evidence first (1226)", () => {
  test("a ref that collides with another item's id resolves to the mirror that NAMES its ticket path", async () => {
    const db = freshDb();
    stripMirror(db);
    readyingMirror(db);


    expect(await ticketPathClaim(db, "1133")).toEqual({ kind: "item", itemId: "1135" });

    expect(await ticketPathClaim(db, "1135")).toEqual({ kind: "none" });
    expect(await ticketItemIdFor(db, "1135")).toBe("1135");

    expect(await ticketItemIdFor(db, "1121")).toBe("1133");


    expect((await enqueueSpinoff(db, { ticketRef: "1133", repo: "/r/repo", branch: "1133", mode: "interactive", brief: "x" })).row.item_id).toBe("1135");
    expect((await enqueueSpinoff(db, { ticketRef: "1121", repo: "/r/repo", branch: "1121", mode: "interactive", brief: "x" })).row.item_id).toBe("1133");
  });

  test("a DEDUPED dispatch re-resolves the row it hands back, and keeps the correction (1226)", async () => {
    const db = freshDb();
    stripMirror(db);
    readyingMirror(db);
    const first = await enqueueSpinoff(db, { ticketRef: "1133", repo: "/r/repo", branch: "1133", mode: "interactive", brief: "x" });

    db.query("UPDATE spinoff SET item_id = '1133' WHERE id = ?").run(first.row.id);

    const again = await enqueueSpinoff(db, { ticketRef: "1133", repo: "/r/repo", branch: "1133", mode: "interactive", brief: "x" });
    expect(again.deduped).toBe(true);


    expect(again.row.item_id).toBe("1135");
    expect(again.collision).toBe("1133");
    const stored = db.query("SELECT item_id FROM spinoff WHERE id = ?").get(first.row.id) as { item_id: string } | null;
    expect(stored?.item_id).toBe("1135");
  });

  test("a row's identity is its ref's path first, then what it recorded, then the ref as an id", async () => {
    const db = freshDb();
    stripMirror(db);
    readyingMirror(db);
    item(db, "1142", "The stamp route");


    expect(await rowItemId(db, { ticket_ref: "1133", item_id: "1133" })).toBe("1135");

    expect(await rowItemId(db, { ticket_ref: "1133", item_id: null })).toBe("1135");

    expect(await rowItemId(db, { ticket_ref: "1121", item_id: "1133" })).toBe("1133");
    expect(await rowItemId(db, { ticket_ref: "9999", item_id: "1133" })).toBe("1133");

    expect(await rowItemId(db, { ticket_ref: "1142", item_id: null })).toBe("1142");

    expect(await rowItemId(db, { ticket_ref: "CUE-9894", item_id: null })).toBeNull();
  });

  test("the path refs are kept apart from the item's own id, and a tie is not settled", async () => {
    const db = freshDb();
    const strip = { id: "1133", body: "wayfinder/tickets/1121-strip-ob.md — the S2 half" };
    expect(itemTicketPathRefs(strip)).toEqual(["1121"]);
    expect(itemDispatchRefs(strip)).toEqual(["1133", "1121"]);
    expect(itemTicketPathRefs({ id: "1142", body: null })).toEqual([]);

    const own = { id: "1142", body: "wayfinder/tickets/1142-the-stamp-route.md — this one" };
    expect(itemTicketPathRefs(own)).toEqual(["1142"]);
    expect(itemDispatchRefs(own)).toEqual(["1142"]);







    item(db, "1", "first", "wayfinder/tickets/9-something.md");
    item(db, "2", "second", "wayfinder/tickets/9-something.md");
    item(db, "9", "the coincidence");
    expect(await ticketPathClaim(db, "9")).toEqual({ kind: "ambiguous" });
    expect(await ticketItemIdFor(db, "9")).toBeNull();
    expect(await rowItemId(db, { ticket_ref: "9", item_id: null })).toBeNull();
    expect(await rowItemId(db, { ticket_ref: "9", item_id: "9" })).toBeNull();

    expect(await ticketPathClaim(db, "9-is-not-a-ref")).toEqual({ kind: "none" });
    expect(await ticketItemIdFor(db, "9")).toBeNull();
    expect(await ticketItemIdFor(db, "1")).toBe("1");
  });
});

describe("closing an item settles the threads that SERVE it, and no others (1226)", () => {
  test("close leaves settled and archived threads alone", async () => {
    const path = freshDbPath();
    const db = openDb(path);
    stripMirror(db);
    const threads = ["asleep", "archived", "open"];
    for (const thread of threads) await dispatched(db, { ref: thread, itemId: "1133", thread });
    db.close();
    const fake = fakeSettle(threads);
    const result = await runCli(path, ["close", "1133"]);
    expect(result.code).toBe(0);
    expect(fake.sends).toEqual(["open"]);
    expect(fake.settled).toEqual(["open"]);
    expect(result.out).toContain("asleep is already settled");
    expect(result.out).toContain("archived is already archived");
  });

  test("`ob close 1133` tells the strip's thread only — not the readying-note row's", async () => {
    const db = freshDb();
    stripMirror(db);
    readyingMirror(db);

    await dispatched(db, { ref: "1121", thread: "mcp:strip" });

    await dispatched(db, { ref: "1133", itemId: null, thread: "mcp:readying" });
    const fake = fakeSettle(["mcp:strip", "mcp:readying"]);



    expect(await settledBy(db, "1133")).toEqual(["mcp:strip"]);
    expect(fake.settled).toEqual(["mcp:strip"]);

    expect(await settledBy(db, "1135")).toEqual(["mcp:readying"]);

    expect(await settledBy(db, "1121")).toEqual([]);
  });

  test("a row whose recorded item its ref's ticket path contradicts is re-resolved", async () => {
    const db = freshDb();
    stripMirror(db);
    readyingMirror(db);

    await dispatched(db, { ref: "1133", itemId: "1133", thread: "mcp:readying" });
    fakeSettle(["mcp:readying"]);

    expect(await settledBy(db, "1133")).toEqual([]);
    expect(await settledBy(db, "1135")).toEqual(["mcp:readying"]);
  });

  test("the bare-id fallback still binds a row queued before the identity column", async () => {
    const db = freshDb();
    item(db, "1142", "The stamp route");
    await dispatched(db, { ref: "1142", itemId: null, thread: "mcp:1142" });
    fakeSettle(["mcp:1142"]);

    expect(await ticketPathClaim(db, "1142")).toEqual({ kind: "none" });
    expect(await settledBy(db, "1142")).toEqual(["mcp:1142"]);
  });

  test("`ob close 1133` tells the LAND to the strip's builder only, on the CLI (1226)", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    stripMirror(db);
    readyingMirror(db);
    await dispatched(db, { ref: "1121", thread: "mcp:strip" });
    await dispatched(db, { ref: "1133", itemId: null, thread: "mcp:readying" });
    db.close();




    const fake = fakeSettle(["mcp:strip", "mcp:readying"]);
    const r = await runCli(dbPath, ["close", "1133"]);
    expect(r.code).toBe(0);
    expect(fake.sends).toEqual(["mcp:strip"]);
    expect(fake.settled).toEqual(["mcp:strip"]);
    expect(r.out).not.toContain("mcp:readying");
    expect(r.err).not.toContain("mcp:readying");
  });

  test("`ob close` marks the item's own rows landed, and only those (1589)", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    stripMirror(db);
    readyingMirror(db);
    const strip = await dispatched(db, { ref: "1121", thread: "mcp:strip" });
    const readying = await dispatched(db, { ref: "1133", itemId: null, thread: "mcp:readying" });
    db.query("UPDATE spinoff SET status = 'ready-for-gate' WHERE id = ?").run(strip);
    db.close();

    fakeSettle(["mcp:strip", "mcp:readying"]);
    const r = await runCli(dbPath, ["close", "1133"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("marked landed: 1121");
    const after = openDb(dbPath);
    const status = (id: number) => (after.query("SELECT status FROM spinoff WHERE id = ?").get(id) as { status: string }).status;
    expect(status(strip)).toBe("merged");
    expect(status(readying)).toBe("launched");
    after.close();
  });

  test("`ob close` leaves an abandoned (failed) row's thread alone: no land reply, no second settle (OB-1685)", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    stripMirror(db);
    const abandoned = await dispatched(db, { ref: "1121", thread: "mcp:abandoned" });
    db.query("UPDATE spinoff SET status = 'failed', error = 'abandoned: dropped' WHERE id = ?").run(abandoned);
    db.close();

    const fake = fakeSettle(["mcp:abandoned"]);
    const r = await runCli(dbPath, ["close", "1133"]);
    expect(r.code).toBe(0);
    expect(fake.sends).toEqual([]);
    expect(fake.settled).toEqual([]);
    expect(r.out).toContain("failed or abandoned");
  });

  test("a row whose ref will not resolve is NAMED, never skipped in silence (1226)", async () => {    const dbPath = freshDbPath();
    const db = openDb(dbPath);

    item(db, "1", "first mirror", "wayfinder/tickets/9-something.md");
    item(db, "2", "second mirror", "wayfinder/tickets/9-something.md");
    item(db, "9", "the stamp route");
    await dispatched(db, { ref: "9", itemId: null, thread: "mcp:ambiguous" });
    db.close();

    const fake = fakeSettle(["mcp:ambiguous"]);
    const r = await runCli(dbPath, ["close", "9"]);
    expect(r.code).toBe(0);

    expect(fake.sends).toEqual([]);
    expect(fake.settled).toEqual([]);
    expect(r.err).toContain("spinoff #1 (ref '9')");
    expect(r.err).toContain("left unresolved");
  });

  test("an unresolved candidate suppresses the no-row line, which would contradict it (1226)", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);


    item(db, "1", "first mirror", "wayfinder/tickets/1124-one.md");
    item(db, "2", "second mirror", "wayfinder/tickets/1124-two.md");
    item(db, "1134", "T3 integration P1", "wayfinder/tickets/1124-t3-read-surface.md — the read half");
    await dispatched(db, { ref: "1124", itemId: null, thread: "mcp:ambiguous" });
    db.close();

    const fake = fakeSettle(["mcp:ambiguous"]);
    const r = await runCli(dbPath, ["close", "1134"]);
    expect(r.code).toBe(0);
    expect(fake.settled).toEqual([]);
    expect(r.err).toContain("spinoff #1 (ref '1124')");
    expect(r.err).not.toContain("no spinoff row serves it");
  });
  test("a serving row with no thread id suppresses the no-row line too (1226)", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);



    item(db, "1134", "T3 integration P1", "wayfinder/tickets/1124-t3-read-surface.md — the read half");
    await dispatched(db, { ref: "1124", itemId: null, thread: null });



    await dispatched(db, { ref: "9999", thread: "mcp:other" });
    db.close();

    const fake = fakeSettle(["mcp:other"]);
    const r = await runCli(dbPath, ["close", "1134"]);
    expect(r.code).toBe(0);
    expect(fake.settled).toEqual([]);
    expect(fake.sends).toEqual([]);
    expect(r.err).not.toContain("no spinoff row serves it");
  });
});

describe("a colliding ref is REPORTED rather than picked silently (1226)", () => {
  test("the line names both items, and stays silent in every ordinary case", () => {
    expect(collidingRefWarning("1133", "1135", "1133")).toBe(
      "spinoff: '1133' is both item 1133's id and the ticket path item 1135 names — bound to 1135, the path being the specific evidence",
    );

    expect(collidingRefWarning("1142", "1142", "1142")).toBeNull();
    expect(collidingRefWarning("1124", "1134", null)).toBeNull();
    expect(collidingRefWarning("1124", null, null)).toBeNull();
  });

  test("`ob spinoff 1133` binds to item 1135 and says why, on the CLI", async () => {
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const db = openDb(dbPath);
    stripMirror(db);
    readyingMirror(db);
    db.close();

    const r = await runCli(dbPath, ["spinoff", "queue", "--no-check", "a test fixture", "1133", "--repo", repo, "--branch", "1133"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("both item 1133's id and the ticket path item 1135 names");
    expect(r.err).toContain("bound to 1135");
    const rows = JSON.parse((await runCli(dbPath, ["spinoff", "list", "--json"])).out) as Array<{ item_id: string | null }>;
    expect(rows[0]!.item_id).toBe("1135");


    const plain = await runCli(dbPath, ["spinoff", "queue", "--no-check", "a test fixture", "1135", "--repo", repo, "--branch", "1135"]);
    expect(plain.code).toBe(0);
    expect(plain.err).toBe("");
  });
});
