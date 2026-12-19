import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { checkRegister } from "../../../apps/cli/test/release-story.ts";

test("Postgres release register on 20 May, lifecycle and concurrent allocation", async () => {
  const lease = await leaseRealPgDb();
  try {
    const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
    try {
      await checkRegister(store);
    } finally {
      await store.close();
    }
  } finally {
    await lease.release();
  }
});
