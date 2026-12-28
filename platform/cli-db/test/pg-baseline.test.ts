import { baselineStory } from "../../../apps/cli/test/baseline-story.ts";
import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
test(
  "Postgres agrees a versioned baseline",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await baselineStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);

test(
  "Postgres retains solo evidence",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await baselineStory(store, "test", true);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
