import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { raiseIncident } from "../../../apps/cli/src/incident.ts";
import { createLink, openLink } from "../../../apps/cli/src/jasper-link.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";

test("Postgres incident links recheck officer roles, deputy grants and employment on every open", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const io = "io@example.com", deputyIo = "deputy@example.com";
    const at = "2026-01-01T00:00:00.000Z";
    const ends = "2026-02-01T00:00:00.000Z";
    await store.q.insert(store.t.staffRole).values({ email: io, role: "io", set_by: "admin", set_at: at });
    await store.q.insert(store.t.staffGrant).values({
      kind: "deputy_io", grantee: deputyIo, appointed_by: io, appointed_at: at, ends_at: ends,
    });
    let active = true;
    const directory = { employment: async () => active ? "active" as const : "suspended" as const };
    const input = { source: "staff" as const, raisedBy: "sam@example.com", details: "private" };
    const routing = { io, deputyIo };
    const { ref } = await raiseIncident(store, input, { routing, checkDetails: async () => ({ verdict: "pass" }) });
    const id = await createLink(store, "incident", ref);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await store.q.select().from(store.t.jasperLink)).toMatchObject([{ id, kind: "incident", target: ref }]);
    const [mail] = await store.q.select().from(store.t.mailOutbox);
    const render = () => createLink(store, "incident", ref, mail!.id);
    const ids = await Promise.all([render(), render()]);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(id);
    const open = (email: string, token = id, now = at) => openLink(store, directory, token, email, now);
    for (const email of [io, deputyIo]) {
      expect(await open(email)).toMatchObject({ kind: "incident", incident: { ref, body: input.details } });
    }
    expect(await open(deputyIo, id, ends)).toBeNull();
    expect(await open(input.raisedBy)).toBeNull();
    expect(await open("")).toBeNull();
    expect(await open(io, "x".repeat(43))).toBeNull();
    expect(await open(io, "invalid")).toBeNull();
    for (const verdict of ["hold", "refuse"] as const) {
      const receipt = await raiseIncident(store, input, { routing, checkDetails: async () => ({ verdict, holdId: "held" }) });
      const link = await open(io, await createLink(store, "incident", receipt.ref));
      expect(link?.incident).toMatchObject({ detail_state: verdict === "hold" ? "held" : "refused", body: null });
    }
    active = false;
    expect(await open(io)).toBeNull();
    active = true;
    await store.q.update(store.t.staffRole).set({ ended_at: at });
    expect(await open(io)).toBeNull();
  } finally {
    await store.close?.();
  }
}, spawnBudget(3));
