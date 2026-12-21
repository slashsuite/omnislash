import { staffStory } from "../../../apps/cli/test/staff-records-story.ts";
import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
for (const cancel of [false, true])
  test(
    cancel ? "Postgres ends collection on cancellation" : "Postgres enforces staff record rules",
    async () => {
      const lease = await leaseRealPgDb();
      const store = await openStore({
        kind: "postgres",
        connection: lease.options as unknown as Record<string, unknown>,
      });
      try {
        await staffStory(store, cancel);
      } finally {
        await store.close?.();
      }
    },
    spawnBudget(3),
  );
