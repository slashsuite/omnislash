import { expect, test } from "bun:test";
import { createSigninSession, journeySession, revokeSmokeSession } from "../../../apps/cli/src/jasper-signin.ts";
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

test("Postgres rolls back blocked smoke sign-in before revocation can finish", async () => {
  const lease = await leaseRealPgDb();
  const prior = process.env.OMNISLASH_STORE_TIMEOUT_MS;
  try {
    process.env.OMNISLASH_STORE_TIMEOUT_MS = "100";
    const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
    const person = { google_sub: "jasper-smoke", email: "jasper-smoke@example.test", name: "Smoke", hd: "example.test" };
    const { token } = journeySession();
    try {
      await createSigninSession(store, person, "initial");
      await revokeSmokeSession(store, "initial");
      await lease.sql.begin(async tx => {
        await tx`select id from signin_person where google_sub = 'jasper-smoke' for update`;
        await expect(createSigninSession(store, person, token)).rejects.toThrow();
        await revokeSmokeSession(store, token);
      });
    } finally {
      // Drain any orphaned query before checking for a late commit.
      await store.close();
    }
    expect(await lease.sql`select 1 from signin_session`).toHaveLength(0);
  } finally {
    if (prior === undefined) delete process.env.OMNISLASH_STORE_TIMEOUT_MS;
    else process.env.OMNISLASH_STORE_TIMEOUT_MS = prior;
    await lease.release();
  }
}, spawnBudget(3));
