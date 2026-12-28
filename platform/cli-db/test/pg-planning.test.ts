import { preparePackage } from "../../../apps/cli/test/package-snapshot-story.ts";
import { saveScoping } from "../../../apps/cli/src/scoping-save-planning.ts";
import { emptyScoping, scopingStory } from "../../../apps/cli/test/scoping-plan-story.ts";
import { planAdd, planList, planRead, planSet } from "../../../apps/cli/src/commands/plan.ts";
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { planningStory } from "../../../apps/cli/test/planning-story.ts";

test("initiative planning on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await planningStory(store);

    const q = await planRead(store, "PRJ-14:Q5");
    const writes = await Promise.allSettled(["Alice", "Bob"].map(owner =>
      planSet(store, q.id, { owner, expect: q.revision })));
    expect(writes.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(String(writes.find(r => r.status === "rejected")?.reason)).toContain("changed since you read it");
    expect((await planRead(store, q.id)).revision).toBe(q.revision + 1);

    const first = { initiative: "PRJ-99", release: "R1", title: "Intake" };
    const results = await Promise.allSettled([
      planAdd(store, { ...first, kind: "question", project: "intake" }),
      planAdd(store, { ...first, kind: "scope", project: "second" }),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find(r => r.status === "rejected");
    expect(String(refused?.reason)).toContain("belongs to project");
    expect(await planList(store, { initiative: first.initiative })).toHaveLength(1);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, 120_000);
test("signed scoping on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await scopingStory(store);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, 120_000);

test("two first Scoping saves share one workspace project", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const { directory, personId } = await preparePackage(s);
    const targets = [await emptyScoping(s, directory, "live"), await emptyScoping(s, directory, "live")];
    const rows = await Promise.all(targets.map(target => saveScoping(s, directory, personId,
      { ...target, kind: "scope", fields: { title: "Shipping" } })));
    for (const row of rows) expect(await planRead(s, row.id)).toMatchObject({ key: "S1", project: "jasper-live" });
    expect((await s.q.select().from(s.t.project)).filter(p => p.id === "jasper-live")).toHaveLength(1);
  } finally {
    await s.close?.();
    await lease.release();
  }
}, 120_000);

test("a competing project registration cannot capture the first Scoping save", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const { directory, personId, events } = await preparePackage(s);
    const target = await emptyScoping(s, directory, "live");
    const competitor = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
    try {
      // Commit the competing registration between preflight and the locked recheck.
      let calls = 0;
      await expect(saveScoping(s, { async employment() {
        if (++calls === 2) await competitor.q.insert(competitor.t.project).values({
          id: "jasper-live", name: "jasper-live", kind: "side", created_at: new Date().toISOString(),
        });
        return "active";
      } }, personId, { ...target, kind: "scope", fields: { title: "Shipping" } })).rejects.toHaveProperty("message",
        "The planning items of this initiative are not in one tracker project. Ask an administrator to correct this.");
      expect(await planList(s, { initiative: target.initiative })).toHaveLength(0);
      expect(await events()).toHaveLength(0);
    } finally { await competitor.close?.(); }
  } finally {
    await s.close?.();
    await lease.release();
  }
}, 120_000);
