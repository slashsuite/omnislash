import { expect, test } from "bun:test";
import { planAdd, planResolve } from "../../cli/src/commands/plan.ts";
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
  expect(scope.scope).toHaveLength(13);
  expect(scope.scopeCounts.total).toBe(13);
  for (const smoke of [false, true]) {
    const data = await releaseOverview(store, { ...session, smoke }, "PRJ-14", "R1");
    if (data.kind !== "ok") throw new Error("Missing overview");
    expect(data.workspace).toBe("live");
    expect(data.overview).toMatchObject({ questions: 1, questionTotal: 1, scope: { in: 4, out: 2, total: 13 } });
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

test("projects only five open questions by blocking, due date and numeric key after access checks", async () => {
  const { store, session } = await fixture();
  const input = { project: "intake", initiative: "PRJ-14", release: "R1", kind: "question" };
  for (const [key, blocking, due] of [
    ["Q1", false, "2026-01-01"], ["Q2", true, "2026-02-02"], ["Q10", true, "2026-02-02"],
    ["Q3", true, null], ["Q4", true, "2026-02-01"], ["Q5", false, null],
  ] as const) {
    await planAdd(store, { ...input, key, title: "Check " + key, blocking, ...(due && { due, owner: "Sam" }) });
  }
  await planAdd(store, { ...input, title: "Shared", blocking: false, owner: "Sam, Ana" });
  const closed = await planAdd(store, { ...input, title: "Answered", due: "2025-12-01" });
  await planResolve(store, closed.id, { expect: closed.revision, resolution: "Confirmed" });
  const data = await releaseOverview(store, session, "PRJ-14", "R1", Date.parse("2026-02-02T12:00Z"));
  if (data.kind !== "ok") throw new Error("Missing overview");
  expect(data.overview.questions).toBe(7);
  expect(data.overview.questionTotal).toBe(8);
  expect(data.overview.questionOwners).toEqual([
    { owner: "Sam", open: 5, blocking: 3, overdue: 2 },
    { owner: "Ana", open: 1, blocking: 0, overdue: 0 },
    { owner: null, open: 2, blocking: 1, overdue: 0 },
  ]);
  const rows = data.overview.nextQuestions;
  expect(data.overview.blocking).toBe(4);
  expect(rows?.map(row => row.overdue)).toEqual([true, false, false, false, true]);
  expect(rows?.map(row => row.key)).toEqual(["Q4", "Q2", "Q10", "Q3", "Q1"]);
  expect(rows?.[0]).toEqual({ key: "Q4", blocking: true, title: "Check Q4", owner: "Sam", due: "2026-02-01", overdue: true });
  expect(rows?.[3]).toEqual({ key: "Q3", blocking: true, title: "Check Q3", owner: null, due: null, overdue: false });
});

test("only active owners on the same project count as stakeholders without exposing their email", async () => {
  const { store, session } = await fixture();
  const { key } = await createInitiative(store, { workspace: "test", title: "Stock", business: "Office" });
  await openRelease(store, key);
  const roles = store.t.projectRole;
  const at = "2026-01-01T00:00:00Z";
  const assignment = { initiative_key: key, assigned_by: "CEO", assigned_at: at };
  const read = () => releaseOverview(store, session, key, "R1");
  await store.q.insert(roles).values([
    { ...assignment, role: "pm", email: "pm@example.test" },
    { ...assignment, role: "sponsor", email: "lead@example.test" },
    { ...assignment, initiative_key: "PRJ-14", role: "data_owner", email: "other@example.test" },
  ]);
  expect(await read()).toMatchObject({ kind: "ok", hasStakeholders: false });
  for (const role of ["business_owner", "process_owner", "data_owner"] as const) {
    const email = role + "@example.test";
    await store.q.insert(roles).values({ ...assignment, role, email });
    const data = await read();
    expect(data).toMatchObject({ kind: "ok", hasStakeholders: true });
    expect(JSON.stringify(data)).not.toContain(email);
    await store.q.update(roles).set({ ended_at: at }).where(eq(roles.email, email));
    expect(await read()).toMatchObject({ kind: "ok", hasStakeholders: false });
  }
});
