import { preparePackage } from "../../../apps/cli/test/package-snapshot-story.ts";
import { freezeSnapshot } from "../../../apps/cli/src/package-snapshot.ts";
// OB-2004 -- reference documents on Postgres: a reference is outside the queue, and an edit keeps the
// previous text as a version that a history read returns. Follows pg-items-337 (the ob 325 harness: a local
// cluster on a unix socket, no network, no live database).
import { describe, expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { appendNote, deleteItem, createItem, editItem, queryItems, referenceVersions } from "../../../apps/cli/src/items.ts";
import { setTodayRank } from "../../../apps/cli/src/workflow.ts";
import { openItemsFor } from "../../../apps/cli/src/commands/status.ts";
import { docCreate, docList, docRead, docSet } from "../../../apps/cli/src/commands/doc.ts";
import { getItem } from "../../../apps/cli/src/items.ts";

describe("reference documents on Postgres (OB-2004)", () => {
  test(
    "absent from queryItems({open}) and openItemsFor; an edit then a history read returns the previous body",
    async () => {
      const lease = await leaseRealPgDb({ observe: "document" });
      const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
      try {
        await registerTestProject(store, { name: "personal", kind: "home" });
        const doc = await docCreate(store, { title: "Bumble profile", project: "personal", body: "original text\n" });
        const task = await createItem(store, { type: "task", title: "a real task" });
        await setTodayRank(store, doc.id, 1);
        await setTodayRank(store, task, 2);

        const open = await queryItems(store, { open: true });
        expect(open.map((r) => r.id)).toContain(task);
        expect(open.map((r) => r.id)).not.toContain(doc.id);
        const all = await queryItems(store, { type: "reference" });
        expect(all.map((r) => r.id)).toEqual([doc.id]);

        const inStatus = await openItemsFor(store);
        expect(inStatus.map((r) => r.id)).toContain(task);
        expect(inStatus.map((r) => r.id)).not.toContain(doc.id);

        // edit, then read the history back
        await docSet(store, (await getItem(store, doc.id))!, { body: "second text" });
        const versions = await referenceVersions(store, doc.id);
        expect(versions).toHaveLength(1);
        expect(versions[0]!.body).toBe("original text\n");
        expect(versions[0]!.title).toBe("Bumble profile");

        await editItem(store, doc.id, { title: "Bumble v2" });
        await appendNote(store, doc.id, "note");
        const read = await docRead(store, (await getItem(store, doc.id))!);
        expect(read.versions.map((v) => v.n)).toEqual([1, 2, 3]);
        expect(read.versions[0]!.body).toBe("original text\n");
        expect((await docList(store, "personal")).map((r) => r.id)).toEqual([doc.id]);
      } finally {
        await store.close?.();
      }
    },
    spawnBudget(3),
  );

  test(
    "only one concurrent save can replace the same expected version",
    async () => {
      const lease = await leaseRealPgDb({ observe: "document" });
      const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
      try {
        await registerTestProject(store, { name: "personal", kind: "home" });
        const doc = await docCreate(store, { title: "Race", project: "personal", body: "original" });
        const row = (await getItem(store, doc.id))!;
        const results = await Promise.allSettled(
          ["first", "second"].map((body) => docSet(store, row, { body, expect_version: 1 })),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(String(results.find((r) => r.status === "rejected")?.reason)).toContain("changed since you read it");
        expect(await referenceVersions(store, doc.id)).toHaveLength(1);
        expect((await getItem(store, doc.id))!.body).toBe(results[0]!.status === "fulfilled" ? "first" : "second");
      } finally {
        await store.close?.();
      }
    },
    spawnBudget(3),
  );

  test(
    "two edits at once keep two distinct versions, and two notes at once keep both notes",
    async () => {
      const lease = await leaseRealPgDb({ observe: "document" });
      const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
      try {
        await registerTestProject(store, { name: "personal", kind: "home" });
        const doc = await docCreate(store, { title: "Race", project: "personal", body: "P0" });
        const row = (await getItem(store, doc.id))!;
        await Promise.all([docSet(store, row, { body: "P1" }), docSet(store, row, { body: "P2" })]);
        const bodies = (await referenceVersions(store, doc.id)).map((v) => v.body);
        expect(bodies).toHaveLength(2);
        expect(bodies).toContain("P0");
        expect(bodies.includes("P1") || bodies.includes("P2")).toBe(true);

        await Promise.all([appendNote(store, doc.id, "note A"), appendNote(store, doc.id, "note B")]);
        const body = (await getItem(store, doc.id))!.body ?? "";
        expect(body).toContain("note A");
        expect(body).toContain("note B");
      } finally {
        await store.close?.();
      }
    },
    spawnBudget(3),
  );
});

test("a concurrent freeze guards edits, notes and deletion until commit", async () => {
  const lease = await leaseRealPgDb({ observe: "document" });
  const connect = () => openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const store = await connect(), writer = await connect();
  try {
    const { directory, personId, releaseId, f3, freeze } = await preparePackage(store);
    async function waitForWriter() {
      for (let i = 0; i < 200; i++) {
        const waiting = await lease.sql`select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
        if (waiting.length) return;
        await Bun.sleep(10);
      }
      throw new Error("writer never waited on freeze");
    }
    for (const mutate of [
      (id: string) => editItem(writer, id, { title: "lost", priority: 2 }),
      (id: string) => appendNote(writer, id, "lost"),
      (id: string) => deleteItem(writer, id),
    ]) {
      const doc = await createItem(store, { type: "reference", title: "Original" });
      let pending!: Promise<string>;
      const snapshot = await store.txn("hold freeze until writer waits", async tx => {
        const frozen = await freezeSnapshot(tx, { directory }, { personId }, { releaseId, doc, docVersion: 1 });
        pending = mutate(doc).then(() => "wrote", String);
        await waitForWriter();
        return frozen;
      });
      expect(await pending).toContain(snapshot.id);
      expect(await getItem(store, doc)).toMatchObject({ title: "Original", body: null });
    }
    const doc = await createItem(store, { type: "reference", title: "Original" });
    const row = (await getItem(store, doc))!;
    const first = await freeze({ doc, docVersion: 1 });
    const state = async () => [
      await lease.sql`select * from item where id=${doc}`,
      await lease.sql`select * from event order by id`,
      await lease.sql`select * from package_snapshot order by id`,
      await lease.sql`select * from snapshot_item order by snapshot_id,key`,
    ];
    const before = await state();
    await expect(docSet(store, row, { body: "lost", expect_version: 0 })).rejects.toThrow("invalid --expect-version");
    expect(await state()).toEqual(before);
    const smuggled = { body: "lost", expectVersion: 1 };
    for (const write of [
      () => editItem(store, doc, smuggled),
      () => editItem(store, doc, { title: "lost", priority: 2 }),
      () => docSet(store, row, { title: "lost" }),
      () => docSet(store, row, { body: "lost", expect_version: 2 }),
      () => appendNote(store, doc, "lost"),
      () => deleteItem(store, doc),
    ]) {
      await expect(write()).rejects.toThrow(first.id);
      expect(await state()).toEqual(before);
    }
    await expect(editItem(store, f3, { title: "lost" })).rejects.toThrow("planning item");
    await editItem(store, doc, { priority: 2 });
    let loser!: Promise<string>;
    await store.txn("hold the winning save", async tx => {
      await docSet(tx, row, { body: "winner", expect_version: 1 });
      loser = docSet(writer, row, { body: "lost", expect_version: 1 }).then(() => "wrote", String);
      await waitForWriter();
    });
    expect(await loser).toContain(first.id);
    await expect(appendNote(store, doc, "lost")).rejects.toThrow(first.id);
    const second = await freeze({ doc, docVersion: 2 });
    const frozen = await state();
    await expect(deleteItem(store, doc)).rejects.toThrow(first.id);
    await docSet(store, row, { title: "Final", expect_version: 2 });
    expect(await referenceVersions(store, doc)).toMatchObject([{ title: "Original", body: "" }, { body: "winner" }]);
    expect(second.doc_version).toBe(2);
    expect((await state()).slice(2)).toEqual(frozen.slice(2));
  } finally {
    await writer.close?.();
    await store.close?.();
    await lease.release();
  }
}, spawnBudget(10));
