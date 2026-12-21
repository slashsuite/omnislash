import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { openRelease } from "../../cli/src/releases.ts";
import { setCompanyRole } from "../../cli/src/staff.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { at, ceo, key } from "../../cli/test/staff-story.ts";
import { sessionPerson } from "../src/server/jasper/person.ts";
import { writeCost } from "../src/server/jasper/scoping-cost.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";

test("only an architect can record or repair cost and only cost readiness changes", async () => {
  const store = sqliteStoreFor(freshDb());
  await setConfig(store, "jasper_signin_domain", "example.test");
  const { directory, personId, ownerId } = await preparePackage(store);
  const session = async (email: string) => ({
    person: (await sessionPerson(store, directory, email, "example.test"))!, smoke: false,
  });
  const architect = await session("manager@example.test");
  const viewer = await session("owner@example.test");
  await setCompanyRole(store, directory, ceo, "architect", "manager@example.test");
  const { id } = await openRelease(store, key, { stage: 3 });
  const release = id.split("/")[1]!;
  const read = async (who = personId) => (await loadScoping(store, key, release, who))!;
  const baseline = await read();
  expect(baseline.cost).toEqual({ estimate: null, revision: 0, canEdit: true });
  const data = { initiative: key, release, workspace: "live", estimate: "ZAR 500 per month", expected: 0 } as const;
  for (const denied of [null, viewer, { ...architect, smoke: true }, { ...architect, person: { personId, staff: null } }])
    expect((await writeCost(store, denied, data)).error).toContain("architect");
  expect((await writeCost(store, architect, { ...data, workspace: "test" })).error).toContain("workspace");
  expect((await writeCost(store, architect, { ...data, estimate: " bad" })).error).toContain("plain text");
  expect((await read()).cost).toEqual(baseline.cost);
  expect(await writeCost(store, architect, data)).toEqual({ error: null });
  expect((await writeCost(store, architect, data)).error).toContain("Reload");
  expect((await writeCost(store, architect, { ...data, expected: 1 })).error).toContain("already saved");
  const saved = await read(ownerId);
  expect(saved.cost).toEqual({ estimate: data.estimate, revision: 1, canEdit: false });
  expect(saved.checks.filter((c, i) => !Bun.deepEquals(c, baseline.checks[i])).map(c => c.id)).toEqual(["cost"]);
  expect(saved.checks.find(c => c.id === "cost")?.pass).toBe(true);
  const smoke = await loadScoping(store, key, release);
  expect(smoke?.cost).toBeUndefined();
  expect(smoke?.checks).toEqual(baseline.checks);
  await store.q.insert(store.t.scopingRecord).values({ release_id: id, kind: "cost", key: "estimate",
    revision: 2, record: "{", recorded_at: at, recorded_by: ceo });
  const broken = await read();
  expect(broken.cost).toEqual({ estimate: null, revision: 2, canEdit: true });
  expect(broken.checks).toEqual(baseline.checks);
  expect(await writeCost(store, architect, { ...data, expected: 2 })).toEqual({ error: null });
  expect((await read()).checks).toEqual(saved.checks);
});
