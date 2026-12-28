import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freezeStory, freezeRaces } from "../../../apps/cli/test/freeze-release-story.ts";

for (const story of [freezeStory, freezeRaces]) test("Postgres package freeze " + story.name, async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await story(store);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, spawnBudget(2));
