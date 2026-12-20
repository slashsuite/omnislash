import { test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { intakeStory } from "../../cli-core/test/release-intake.test.ts";

test(
  "Postgres keeps intake and its audited release together",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await intakeStory(store);
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
