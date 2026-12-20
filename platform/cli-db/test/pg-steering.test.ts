import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { steeringStory } from "../../../apps/cli/test/steering-story.ts";

test("Steering decisions on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await steeringStory(store);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, spawnBudget(3));
