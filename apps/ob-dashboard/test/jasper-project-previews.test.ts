import { NOT_RECORDED } from "../../cli/src/release-facts.ts";
import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { createInitiative, openRelease, releaseRegister } from "../../cli/src/releases.ts";
import { nearGate, projectPreview } from "../src/server/jasper/project-previews.server.ts";
import { scopingFor } from "../src/server/jasper/scoping-facts.ts";

async function world() {
  const store = sqliteStoreFor(freshDb());
  await setConfig(store, "jasper_signin_domain", "example.test");
  const personId = await createSigninSession(store, {
    google_sub: "staff", email: "staff@example.test", name: "Staff", hd: "example.test",
  }, "session");
  return { store, session: { person: { staff: true, personId }, smoke: false } };
}

for (const workspace of ["live", "test"] as const) {
  test(`${workspace} readiness exposes only passing flags and labels after exact staff visibility`, async () => {
    const { store, session } = await world();
    const { key } = await createInitiative(store, { workspace, title: "Stock", business: "Warehouse" });
    await openRelease(store, key, { stage: 1 });
    const read = (who = session) => projectPreview(store, who, key, "R1", workspace);
    expect(await read({ ...session, person: { ...session.person, staff: false } })).toBeNull();
    expect(await projectPreview(store, session, key, "R2")).toBeNull();
    expect(await projectPreview(store, session, key, "R1", workspace === "live" ? "test" : "live")).toBeNull();
    expect(await read({ ...session, smoke: true })).toMatchObject({ stage: 1, checks: null });
    for (const stage of [1, 3]) {
      await store.q.update(store.t.initiativeRelease).set({ stage });
      const scope = await scopingFor(store, session.person, key, "R1", session.person.personId);
      if (!scope.signedIn || !scope.view) throw new Error("Missing Scoping fixture");
      const checks = (await read())?.checks;
      expect(checks).toEqual(scope.view.checks.map(({ id, label, pass, gaps }) => ({
        label, pass, recorded: !gaps.includes(NOT_RECORDED), empty: id === "check-1",
      })));
      expect(checks?.filter(c => c.empty)).toEqual([{ label: "Questions, risks and sources", pass: true, recorded: true, empty: true }]);
    }
    for (const state of ["paused", "closed"] as const) {
      await store.q.update(store.t.initiativeRelease).set({ state });
      expect(await read()).toMatchObject({ state, checks: null });
    }
  });
}

test("Steering keeps register order, skips failed reads and caps eligible rows without an ownership filter", async () => {
  const { store, session } = await world();
  for (let i = 0; i < 12; i++) {
    const { key } = await createInitiative(store, { title: "Stock " + i, business: "Warehouse" });
    await openRelease(store, key, { stage: i ? 3 : 1 });
  }
  const { rows } = await releaseRegister(store, { workspace: "live", state: "active" });
  const candidates = rows.filter(row => row.stage === 3);
  let running = 0, peak = 0, reads = 0;
  const read: typeof projectPreview = async (_store, _session, key) => {
    reads++;
    const index = candidates.findIndex(row => row.initiative_key === key);
    peak = Math.max(peak, ++running);
    await Promise.resolve();
    running--;
    if (index === 0) throw new Error("private");
    if (index === 1) return null;
    return { id: key + "/R1", stage: 3, state: "active", workspace: "live", stageName: "Scoping",
      checks: [{ label: "First", empty: false, recorded: true, pass: index > 2 }, { label: "Second", empty: false, recorded: true, pass: index > 3 }] };
  };
  expect(await nearGate(store, { ...session, smoke: true }, "live", read)).toEqual({ links: [], unavailable: false });
  expect(peak).toBe(0);
  const result = await nearGate(store, session, "live", read);
  expect(peak).toBe(2);
  expect(reads).toBeLessThanOrEqual(9);
  expect(result).toEqual({ unavailable: true, links: candidates.slice(3, 8).map(({ id, title }) => ({ id, title })) });
});
