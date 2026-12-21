import { guardStory } from "../../../apps/cli/test/scoping-guard-story.ts";
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
for (const first of [undefined, "freeze", "save"] as const) test(
  "Postgres reopens Scoping only after refusal of the latest snapshot" + (first ? ` (${first} first)` : ""),
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      if (!first) return await guardStory(store);
      await guardStory(store, async (releaseId, freeze, edit) => {
        // Queue both writers behind a real row lock, then let PostgreSQL resolve their contention.
        const result = await lease.sql.begin(async tx => {
          await tx`select id from initiative_release where id = ${releaseId} for update`;
          async function waiting(count: number) {
            const start = performance.now();
            while (performance.now() - start < 3000) {
              await tx`select pg_stat_clear_snapshot()`;
              const rows = await tx`select pid from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`;
              if (rows.length === count) return;
              await Bun.sleep(5);
            }
            throw new Error(`Expected ${count} blocked Scoping writers`);
          }
          const saving = first === "save" ? edit() : undefined;
          const freezing = first === "freeze" ? freeze() : undefined;
          await waiting(1);
          const pending = Promise.allSettled([freezing ?? freeze(), saving ?? edit()] as const);
          await waiting(2);
          return { pending };
        });
        const outcomes = await result.pending;
        expect(outcomes[1].status).toBe(first === "save" ? "fulfilled" : "rejected");
        return outcomes;
      });
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
