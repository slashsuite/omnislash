// A scoped token cannot release another user's live lease, even when it sends force=true: the server names the
// token's user as the holder and drops `force`. Only the admin token can force a release.
import { describe, expect, test } from "bun:test";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const alice = scopedUser("alice");
const bob = scopedUser("bob");

describe("lease ownership between scoped users", () => {
  test(
    "alice's lease survives bob's forced release; the admin token's forced release drops it",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        const id = await createItem(store, { type: "task", title: "alpha work", projectId: "alpha" });
        const resource = `ticket:${(await getItem(store, id))?.ref ?? id}`;
        const path = `/leases/${encodeURIComponent(resource)}`;

        const take = await call("/leases", { token: alice.bearer, method: "POST", body: { resource, holder: "alice", ttl_s: 600 } });
        expect(take.status, take.text).toBe(200);

        const forced = await call(`${path}?holder=alice&force=true`, { token: bob.bearer, method: "DELETE" });
        expect(forced.status, forced.text).toBe(200);
        expect(forced.body.released).toBe(false);
        const held = (await call("/leases", { token: ADMIN_TOKEN })).body.leases.find((l: any) => l.resource === resource);
        expect(held?.holder).toBe("alice");

        const admin = await call(`${path}?holder=admin&force=true`, { token: ADMIN_TOKEN, method: "DELETE" });
        expect(admin.status, admin.text).toBe(200);
        expect(admin.body.released).toBe(true);
        expect((await call("/leases", { token: ADMIN_TOKEN })).body.leases.some((l: any) => l.resource === resource)).toBe(false);
      });
    },
    BUDGET,
  );
});
