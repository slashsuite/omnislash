import { planAdd, planList } from "../../../apps/cli/src/commands/plan.ts";
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { planningStory } from "../../../apps/cli/test/planning-story.ts";

test("initiative planning on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await planningStory(store);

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
