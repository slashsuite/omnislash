import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { scopingPlansStory } from "../../../apps/cli/test/scoping-plans-story.ts";

test("Scoping checks the latest plans and appointed owner on PostgreSQL", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({
    kind: "postgres",
    connection: lease.options as unknown as Record<string, unknown>,
  });
  try {
    await scopingPlansStory(store);
  } finally {
    await store.close?.();
  }
}, spawnBudget(3));
