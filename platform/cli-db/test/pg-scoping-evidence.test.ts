import { test } from "bun:test";
import { evidenceStory } from "../../../apps/cli/test/scoping-evidence-story.ts";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";

test("Postgres serializes evidence assignment and confirmation against current inputs", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await evidenceStory(store); } finally { await store.close?.(); }
}, spawnBudget(3));
