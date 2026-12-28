import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { signatureStory } from "../../../apps/cli/test/snapshot-signature-story.ts";

test("Frozen package signatures serialize on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const connect = () => openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const store = await connect(), rival = await connect();
  try {
    await signatureStory(store, rival);
  } finally {
    await rival.close();
    await store.close();
    await lease.release();
  }
}, spawnBudget(3));
