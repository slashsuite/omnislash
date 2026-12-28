import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { planAdd, planList } from "../../../apps/cli/src/commands/plan.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { ScopingAccessError, ensureTracker, scopingAccess } from "../../../apps/cli/src/scoping-plan.ts";
import { saveScoping, scopingWrite } from "../../../apps/cli/src/scoping-save-planning.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { preparePackage } from "../../../apps/cli/test/package-snapshot-story.ts";
import { emptyScoping } from "../../../apps/cli/test/scoping-plan-story.ts";

const trackerSetupError = "The planning items of this initiative are not in one tracker project. Ask an administrator to correct this.";

test("reserved tracker collisions refuse reads and saves even after insert conflict", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    const { directory, personId, events } = await preparePackage(s);
    const target = await emptyScoping(s, directory, "live");
    const add = () => saveScoping(s, directory, personId, { ...target, kind: "scope", fields: { title: "Shipping" } });
    const p = s.t.project;
    await ensureTracker(s, "live");
    const match = eq(p.id, "jasper-live");
    const [original] = await s.q.select().from(p).where(match);
    if (!original) throw new Error("Missing Live tracker");
    for (const patch of [{ name: "different" }, { display_name: null }, { kind: "home" }, { team_name: "other" },
      { key: "ZZ" }, { git_remote: "remote" }, { status: "paused" }, { status: "moving" }, { status: "archived" }]) {
      await s.q.update(p).set({ ...original, ...patch }).where(match);
      expect((await scopingAccess(s, directory, personId, target)).error).toMatch(/tracker/);
      await expect(add()).rejects.toThrow("tracker");
      await expect(ensureTracker(s, "live")).rejects.toThrow(ScopingAccessError);
      expect(await s.q.select().from(p).where(match)).toEqual([{ ...original, ...patch }]);
    }
    expect(await planList(s, { initiative: target.initiative })).toHaveLength(0);
    await ensureTracker(s, "test");
    await planAdd(s, { initiative: target.initiative, release: target.release, kind: "risk", title: "Stock", project: "jasper-test" });
    await expect(add()).rejects.toHaveProperty("message", trackerSetupError);
    expect(await planList(s, { initiative: target.initiative })).toHaveLength(1);
    expect(await events()).toHaveLength(0);
  } finally { db.close(); }
});

test("a misdirected first add rolls back the tracker, item, planning details and events", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    const { directory, personId } = await preparePackage(s);
    const target = await emptyScoping(s, directory, "live");
    // Simulate a different lookup result after the locked project check.
    db.exec(`CREATE TRIGGER redirect AFTER INSERT ON item WHEN NEW.project_id = 'jasper-live'
      BEGIN UPDATE item SET project_id = 'intake' WHERE id = NEW.id; END`);
    const counts = () => ["project", "item", "planning_detail", "event"].map(table =>
      db.query("SELECT count(*) FROM " + table).get());
    const before = counts();
    expect(await scopingWrite(s, directory, { person: { personId, staff: true }, smoke: false },
      { ...target, kind: "scope", fields: { title: "Shipping" } }))
      .toEqual({ error: trackerSetupError, stale: true });
    expect(counts()).toEqual(before);
  } finally { db.close(); }
});
