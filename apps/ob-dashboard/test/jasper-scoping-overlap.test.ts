import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { openRelease } from "../../cli/src/releases.ts";
import { planAdd, planSet } from "../../cli/src/commands/plan.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { key } from "../../cli/test/staff-story.ts";
import { sessionPerson } from "../src/server/jasper/person.ts";
import { writeOverlap } from "../src/server/jasper/scoping-overlap.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";

test("only an assigned PM can verify current scope and a same-day correction clears readiness", async () => {
  const store = sqliteStoreFor(freshDb());
  await setConfig(store, "jasper_signin_domain", "example.test");
  const { directory, personId, ownerId } = await preparePackage(store);
  const session = async (email: string) => ({
    person: (await sessionPerson(store, directory, email, "example.test"))!, smoke: false,
  });
  const pm = await session("manager@example.test");
  const viewer = await session("owner@example.test");
  const { id } = await openRelease(store, key, { stage: 3 });
  const release = id.split("/")[1]!;
  const read = async (who = personId) => (await loadScoping(store, key, release, who))!;
  const scope = await planAdd(store, { project: "intake", initiative: key, release, kind: "scope", title: "Stock" });
  const baseline = await read();
  const { fingerprint, today } = baseline.overlap!;
  const data = { initiative: key, release, workspace: "live", expected: null, fingerprint, dueOn: today, confirmed: true } as const;
  for (const denied of [null, viewer, { ...pm, smoke: true }, { ...pm, person: { personId, staff: null } }])
    expect((await writeOverlap(store, denied, data)).error).toContain("PM");
  expect((await writeOverlap(store, pm, { ...data, workspace: "test" })).error).toContain("workspace");
  expect((await read()).overlap).toEqual(baseline.overlap);
  expect(await writeOverlap(store, pm, data)).toEqual({ error: null });
  expect((await writeOverlap(store, pm, data)).error).toContain("Reload");
  const saved = await read(ownerId);
  expect(saved.overlap).toMatchObject({ checkedOn: today, reason: null, canEdit: false });
  expect(saved.checks.filter((c, i) => !Bun.deepEquals(c, baseline.checks[i])).map(c => c.id)).toEqual(["overlap"]);
  expect(saved.checks.find(c => c.id === "overlap")?.pass).toBe(true);
  expect((await loadScoping(store, key, release))?.overlap).toBeUndefined();
  await planSet(store, scope.id, { expect: 1, title: "Stock count" });
  const stale = await read();
  expect(stale.checks).toEqual(baseline.checks);
  expect(stale.overlap?.reason).toContain("current scope");
});
