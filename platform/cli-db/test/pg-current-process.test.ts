import { processStory } from "../../../apps/cli/test/current-process-story.ts";
import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
test(
  "Postgres validates current evidence independently",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await processStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
