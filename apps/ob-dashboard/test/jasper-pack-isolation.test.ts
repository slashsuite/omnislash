import { expect, test } from "bun:test";
import { planAdd } from "../../cli/src/commands/plan.ts";
import { openStore, sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createItem } from "../../cli/src/items.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { ensureTracker } from "../../cli/src/scoping-plan.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { observeDocument } from "../../cli/test/pack-v2-story.ts";
import { leaseRealPgDb } from "../../cli/test/pg/real-schema.ts";
import { linkNotice } from "../../cli/test/scoping-plans-story.ts";
import { myWork } from "../src/server/jasper/my-work.server.ts";
import { scopingFor } from "../src/server/jasper/scoping-facts.ts";

for (const engine of ["sqlite", "postgres"]) test(engine + " keeps Test pack lookups inside the planning project", async () => {
  const lease = engine === "postgres" ? await leaseRealPgDb() : null;
  const db = lease ? null : freshDb();
  const s = lease ? await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> })
    : sqliteStoreFor(db!);
  try {
    const email = "staff@example.test";
    const personId = await createSigninSession(s, { google_sub: email, email, name: "Staff", hd: "example.test" }, "session");
    const session = { person: { staff: true, personId }, smoke: false };
    for (const workspace of ["live", "test"] as const) await ensureTracker(s, workspace);
    const { key } = await createInitiative(s, { workspace: "test", title: "Trial", business: "Office" });
    const { id } = await openRelease(s, key, { stage: 3 });
    await planAdd(s, { initiative: key, release: "R1", project: "jasper-test", kind: "scope", title: "Test planning" });
    const live = await createItem(s, { type: "reference", projectId: "jasper-live", title: "Live control", body: "Private" });
    const local = await createItem(s, { type: "reference", projectId: "jasper-test", title: "Test control" });
    await linkNotice(s, id, live, 1);
    await linkNotice(s, id, local, 1, "local", "C-2");
    for (const path of ["work", "scoping"]) {
      const foreign = observeDocument(s, live);
      const allowed = observeDocument(foreign.store, local);
      if (path === "work") expect(await myWork(allowed.store, session, "test")).toMatchObject({ owned: 0 });
      else expect(await scopingFor(allowed.store, session.person, key, "R1", personId)).toMatchObject({ signedIn: true, view: expect.anything() });
      expect(allowed.reads.map(r => r.rows)).toEqual([[{ revisions: 0 }]]);
      expect(foreign.reads).toHaveLength(1);
      const [lookup] = foreign.reads;
      expect(lookup!.params).toEqual(["ob", "reference_version", live, "jasper-test", "reference"]);
      expect(lookup!.sql).toContain('"event"."item_id" = "item"."id"');
      expect(lookup!.rows).toEqual([]);
      expect(foreign.history).toEqual([]);
      expect(foreign.writes).toEqual([]);
    }
  } finally {
    await s.close();
    db?.close();
    await lease?.release();
  }
}, 30000);
