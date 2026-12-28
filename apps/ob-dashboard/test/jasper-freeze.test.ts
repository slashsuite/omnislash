import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { freezeRelease, writeFreeze } from "../src/server/jasper/freeze.ts";
import { writeSnapshot } from "../../cli/src/package-snapshot.ts";
import { createItem } from "../../cli/src/items.ts";
import { setConfig } from "../../cli/src/config.ts";
import { freezeFixture, freezeStory } from "../../cli/test/freeze-release-story.ts";

test("only a complete current package can advance to the Scoped gate", async () => {
  const db = freshDb();
  try {
    await freezeStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("freeze rejects unsigned, smoke and malformed requests and returns only open check labels", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  try {
    await setConfig(store, "jasper_signin_domain", "example.test");
    const { target, pm } = await freezeFixture(store, "live");
    const data = { ...target, latest: 0 };
    const session = { person: { personId: pm.personId, staff: true }, smoke: false };
    for (const caller of [null, { ...session, smoke: true }, { ...session, person: { ...session.person, staff: false } }])
      expect((await writeFreeze(store, caller, data)).error).toContain("Only the assigned PM");
    const directory = { employment: async () => { throw new Error("Unexpected directory lookup"); } };
    for (const latest of [-1, 0.5, NaN, "0", null])
      await expect(freezeRelease(store, directory, pm.personId, { ...data, latest: latest as number })).rejects.toThrow("Reload");
    expect(await writeFreeze(store, session, data)).toEqual({ error: "Open checks: Evidence." });
    expect(await store.q.select().from(store.t.packageSnapshot)).toHaveLength(0);
  } finally {
    db.close();
  }
});

test("a snapshot with frozen checks still requires the current reference version", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  try {
    const { id, pm } = await freezeFixture(store, "test");
    const doc = await createItem(store, { type: "reference", title: "Draft package" });
    const stamp = { by: "person:" + pm.personId, personId: pm.personId, session: true };
    await expect(store.txn("version check", tx => writeSnapshot(tx, stamp, {
      releaseId: id, doc, docVersion: 2, extra: [{ source: "check", key: "cost", content: { pass: true, gaps: [] } }],
    }))).rejects.toThrow("changed since you read it");
    expect(await store.q.select().from(store.t.packageSnapshot)).toHaveLength(0);
  } finally {
    db.close();
  }
});
