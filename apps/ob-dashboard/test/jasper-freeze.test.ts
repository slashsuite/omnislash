import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { writeFreeze } from "../src/server/jasper/freeze.ts";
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
    for (const latest of [-1, 0.5, NaN, "0", null])
      expect((await writeFreeze(store, session, { ...data, latest: latest as number })).error).toContain("Reload");
    expect(await writeFreeze(store, session, data)).toEqual({ error: "Open checks: Evidence." });
    expect(await store.q.select().from(store.t.packageSnapshot)).toHaveLength(0);
  } finally {
    db.close();
  }
});
