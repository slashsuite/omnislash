import { expect, test } from "bun:test";
import { planSet } from "../../../apps/cli/src/commands/plan.ts";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { freezeSnapshot, showSnapshot } from "../../../apps/cli/src/package-snapshot.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { packageSnapshotStory } from "../../../apps/cli/test/package-snapshot-story.ts";

test("Frozen release packages serialize with other freezes and planning edits on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const connect = () => openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const store = await connect(), writer = await connect();
  try {
    const { freeze, f3, releaseId, directory, personId } = await packageSnapshotStory(store);
    let pending: ReturnType<typeof freeze>;
    async function startBlockedFreeze() {
      pending = freeze();
      expect(await Promise.race([pending, Bun.sleep(300).then(() => "pending")])).toBe("pending");
    }
    await lease.sql.begin(async tx => {
      await tx`select id from initiative_release where id = ${releaseId} for no key update`;
      await startBlockedFreeze();
    });
    expect((await pending!).n).toBe(10);
    // A shared document lock could serialize the pair even with no release lock.
    const doc = await createItem(writer, { type: "reference", title: "Other package" });
    const pair = await Promise.all([
      freeze(),
      freezeSnapshot(writer, { directory }, { personId }, { releaseId, doc, docVersion: 1 }),
    ]);
    expect(pair.map(row => row.n).sort((a, b) => a - b)).toEqual([11, 12]);
    await writer.txn("hold planning edit", async tx => {
      await planSet(tx, f3, { expect: 2, title: "Committed during freeze" });
      await startBlockedFreeze();
    });
    const { items } = await showSnapshot(store, (await pending!).id);
    expect(items.find(i => i.key === "F3")).toMatchObject({ revision: 3, content: { title: "Committed during freeze" } });
  } finally {
    await writer.close?.();
    await store.close?.();
    await lease.release();
  }
}, spawnBudget(3));
