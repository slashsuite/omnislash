import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { heldInputStory } from "../../../apps/cli/test/held-input-story.ts";

test(
  "Sensitive input and hold decisions on Postgres",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await heldInputStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
