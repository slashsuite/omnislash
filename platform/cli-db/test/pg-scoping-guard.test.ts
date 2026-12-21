import { guardStory } from "../../../apps/cli/test/scoping-guard-story.ts";
import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
test(
  "Postgres reopens Scoping only after refusal of the latest snapshot",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await guardStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
