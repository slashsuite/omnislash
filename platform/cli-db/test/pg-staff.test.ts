import { expect, test } from "bun:test";
import { isNull } from "drizzle-orm";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { assignProjectRole, bootstrapCeo } from "../../../apps/cli/src/staff.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { staffStory, initiative, at, key, sponsor, ceo } from "../../../apps/cli/test/staff-story.ts";
async function open() {
  const lease = await leaseRealPgDb();
  return () => openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
}
test(
  "Staff appointments, delegation and revocation on Postgres",
  async () => {
    const s = await (await open())();
    try {
      await staffStory(s);
    } finally {
      await s.close?.();
    }
  },
  spawnBudget(3),
);
test(
  "Concurrent bootstrap and owner assignments serialize across connections",
  async () => {
    const connect = await open(),
      s = await connect(),
      other = await connect();
    const d = { employment: async () => "active" as const };
    try {
      const results = await Promise.allSettled([bootstrapCeo(s, d, ceo, at), bootstrapCeo(other, d, sponsor, at)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rows = await s.q.select().from(s.t.staffRole);
      expect(rows).toHaveLength(1);
      await initiative(s, key, 14);
      await assignProjectRole(s, d, rows[0]!.email, key, "sponsor", sponsor, at);
      await Promise.all(
        [s, other].map((db, i) =>
          assignProjectRole(db, d, sponsor, key, "business_owner", `owner${i}@example.test`, at),
        ),
      );
      const active = await s.q.select().from(s.t.projectRole).where(isNull(s.t.projectRole.ended_at));
      expect(active.filter((r) => r.role === "business_owner")).toHaveLength(1);
    } finally {
      await s.close?.();
      await other.close?.();
    }
  },
  spawnBudget(3),
);
