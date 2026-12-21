import { expect, test } from "bun:test";
import { planAdd } from "../../cli/src/commands/plan.ts";
import { setConfig } from "../../cli/src/config.ts";
import { eq } from "../../cli/src/db/orm.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { intakeView } from "../../cli/src/release-intake.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { staffDirectoryFor } from "../../cli/src/staff-admin.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { releaseOverview } from "../src/server/jasper/release-overview.server.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";

async function fixture() {
  const store = sqliteStoreFor(freshDb());
  const { personId } = await preparePackage(store);
  await setConfig(store, "jasper_signin_domain", "example.test");
  return { store, session: { person: { personId, staff: true }, smoke: false } };
}

test("missing releases, denied identities and nonstaff return no display facts", async () => {
  const { store, session } = await fixture();
  for (const actor of [null, { ...session, person: { ...session.person, staff: false } },
    { ...session, person: { staff: true, personId: -1 } }]) {
    expect(await releaseOverview(store, actor, "PRJ-14", "R1")).toEqual({ kind: "none" });
  }
  for (const release of ["R2", "PRJ-14/R1", ""]) {
    expect(await releaseOverview(store, session, "PRJ-14", release)).toEqual({ kind: "none" });
  }
});

test("uses full scope counts, open questions and the same failed checks and verified names as the source pages", async () => {
  const { store, session } = await fixture();
  const { personId } = session.person;
  const person = store.t.signinPerson;
  await store.q.update(person).set({ name: "Sam Lee" }).where(eq(person.id, personId));
  const input = { project: "intake", initiative: "PRJ-14", release: "R1" };
  for (let i = 0; i < 6; i++) await planAdd(store, {
    ...input, kind: "scope", title: "Extra " + i, scope_state: i < 4 ? "in" : "out",
  });
  await planAdd(store, { ...input, kind: "question", title: "When?" });
  const intake = await intakeView(store, staffDirectoryFor(store), personId, "PRJ-14", "R1");
  const scope = await loadScoping(store, "PRJ-14", "R1", personId);
  if (!scope || intake.kind !== "ok") throw new Error("Missing source");
  expect(scope.scope).toHaveLength(10);
  expect(scope.scopeCounts.total).toBe(13);
  for (const smoke of [false, true]) {
    const data = await releaseOverview(store, { ...session, smoke }, "PRJ-14", "R1");
    if (data.kind !== "ok") throw new Error("Missing overview");
    expect(data.workspace).toBe("live");
    expect(data.overview).toMatchObject({ questions: 1, scope: { in: 4, out: 2 } });
    const source = smoke ? await loadScoping(store, "PRJ-14", "R1") : scope;
    for (const [area, checks] of [["intake", intake.checks], ["scoping", source!.checks]] as const) {
      const section = data.overview[area]!;
      expect(section.total).toBe(checks.length);
      expect(section.passed).toBe(checks.filter(c => c.pass).length);
      expect(section.waiting.map(row => row.id)).toEqual(checks.filter(c => !c.pass).map(c => c.id));
      expect(section.waiting.find(row => row.role === "PM")?.name).toBe(smoke ? null : "Sam Lee");
      expect(JSON.stringify(section)).not.toContain("@");
    }
  }
});

test("Test release days use completed 24 hour periods, clamp future dates and preserve unknown dates", async () => {
  const { store, session } = await fixture();
  const { key } = await createInitiative(store, { workspace: "test", title: "Test", business: "Office" });
  for (const [at, days] of [["2026-01-01T12:01:00Z", 1], ["2026-01-04", 0], ["bad", null]] as const) {
    const { seq } = await openRelease(store, key, { at });
    const data = await releaseOverview(store, session, key, "R" + seq, Date.parse("2026-01-03T12:00:00Z"));
    expect(data).toMatchObject({ kind: "ok", workspace: "test", overview: { days } });
  }
});
