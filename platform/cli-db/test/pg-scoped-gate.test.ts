import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { scopedGateStory } from "../../../apps/cli/test/scoped-gate-story.ts";

test("Scoped gate shows the newest snapshot and returns refused releases to Scoping on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await scopedGateStory(store);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, spawnBudget(2));
