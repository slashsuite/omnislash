import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { raiseIncident, readIncident, unroutedIncidents } from "../../../apps/cli/src/incident.ts";
import { needsYouFor, sendPendingMail } from "../../../apps/cli/src/needs-you.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";

test("Postgres commits routing before refusal and concurrent senders share the queue", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const routing = { io: "io@example.com", deputyIo: "deputy.io@example.com" };
    const now = "2026-01-11T12:06:00.000Z";
    const { ref } = await raiseIncident(store, { raisedBy: "oncall@example.com", source: "staff", details: "private" }, {
      routing, now: () => "2026-01-11T12:00:00.000Z", checkDetails: async () => ({ verdict: "refuse" }),
    });
    expect(await readIncident(store, ref, routing.io, routing)).toMatchObject({ ref, detail_state: "refused", body: null });
    expect(await needsYouFor(store, routing.deputyIo)).toHaveLength(1);
    expect(await unroutedIncidents(store, now, 5)).toEqual([{ ref, unsent: 2 }]);
    const sent: string[] = [];
    const run = () => sendPendingMail(store, { async send({ to }) { sent.push(to); await Bun.sleep(10); } },
      () => ({ subject: ref, text: ref }));
    await Promise.all([run(), run()]);
    expect(sent.sort()).toEqual([routing.deputyIo, routing.io]);
    expect(await unroutedIncidents(store, now, 5)).toEqual([]);
  } finally {
    await store.close?.();
  }
}, spawnBudget(3));
