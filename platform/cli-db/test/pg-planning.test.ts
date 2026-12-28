import { scopingStory } from "../../../apps/cli/test/scoping-plan-story.ts";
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
