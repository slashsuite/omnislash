// A scoped token cannot release another user's live lease, even when it sends force=true: the server names the
// token's user as the holder and drops `force`. Only the admin token can force a release. A role's delivery hold is
// scoped by its team, and two calls of one user exclude each other.
import { describe, expect, test } from "bun:test";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { addTeam, moveProject } from "../../../apps/cli/src/team.ts";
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

  test(
    "a role's delivery hold: taken for the token's own team only, by one call at a time, and released by that call only",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        await addTeam(store, { name: "red" });
        await moveProject(store, "alpha", "red");
        await addTeam(store, { name: "blue" });
        await moveProject(store, "beta", "blue");
        const red = "role-delivery:red:architect";
        const take = (token: string, resource: string, holder: string, heartbeat = false) => call("/leases", { token, method: "POST", body: { resource, holder, ttl_s: 300, heartbeat } });
        const drop = async (token: string, resource: string, holder: string) => (await call(`/leases/${encodeURIComponent(resource)}?holder=${holder}`, { token, method: "DELETE" })).body.released;

        expect((await take(alice.bearer, "role-delivery:blue:architect", "call-1")).status).toBe(404);
        expect((await take(alice.bearer, "role-delivery:nope:architect", "call-1")).status).toBe(404);

        const first = await take(alice.bearer, red, "call-1");
        expect(first.status, first.text).toBe(200);
        expect(first.body.ok).toBe(true);
        expect((await take(alice.bearer, red, "call-2")).body.ok).toBe(false);
        expect((await take(alice.bearer, red, "call-2", true)).body.ok).toBe(false);
        expect((await take(alice.bearer, red, "call-1", true)).body.ok).toBe(true);
        // The same call id under another user is another holder.
        expect((await take(bob.bearer, red, "call-1")).body.ok).toBe(false);
        expect(await drop(bob.bearer, red, "call-1")).toBe(false);
        expect(await drop(alice.bearer, red, "call-2")).toBe(false);
        expect((await call("/leases", { token: alice.bearer })).body.leases.map((l: any) => [l.resource, l.holder])).toEqual([[red, "alice:call-1"]]);
        expect(await drop(alice.bearer, red, "call-1")).toBe(true);
        expect((await take(alice.bearer, red, "call-2")).body.ok).toBe(true);
      });
    },
    BUDGET,
  );
});
