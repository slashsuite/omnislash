import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { capabilityStory } from "../../../apps/cli/test/capability-story.ts";

test(
  "Scoping confirmations and provider proposals on Postgres",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await capabilityStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
