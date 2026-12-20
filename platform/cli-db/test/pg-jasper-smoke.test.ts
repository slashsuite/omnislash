import { expect, test } from "bun:test";
import { cleanupSmokeRun } from "../../../apps/cli/src/jasper-smoke.ts";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { journeyStory, smokeStory } from "../../../apps/cli/test/jasper-smoke.test.ts";

test(
  "Postgres isolates Jasper smoke runs and rolls back unsafe cleanup",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      await journeyStory(store);
      const second = await smokeStory(store);
      await lease.sql.begin(async tx => {
        await tx`lock table needs_you in row exclusive mode`;
        await expect(cleanupSmokeRun(store, second.runId)).rejects.toThrow();
      });
      expect(await cleanupSmokeRun(store, second.runId)).toBe(1);
    } finally {
      await store.close();
      await lease.release();
    }
  },
  spawnBudget(3),
);
