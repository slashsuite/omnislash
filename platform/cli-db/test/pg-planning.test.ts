import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { planningStory } from "../../../apps/cli/test/planning-story.ts";

test("initiative planning on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await planningStory(store);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, 120_000);
