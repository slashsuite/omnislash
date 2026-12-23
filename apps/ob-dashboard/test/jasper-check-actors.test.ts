import { expect, test } from "bun:test";
import { eq } from "../../cli/src/db/orm.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { checkActors } from "../src/server/jasper/check-actors.ts";

const email = "sam@example.test", at = "2026-01-01T00:00:00Z";
const active = { employment: async () => "active" as const };
const check = (id: string) => ({ id, label: id, pass: false, gaps: [] });
async function fixture() {
  const s = sqliteStoreFor(freshDb());
  const { key } = await createInitiative(s, { title: "Claims", business: "Services" });
  await openRelease(s, key, { stage: 3 });
  const { staffRole, projectRole, signinPerson } = s.t;
  const company = (role: string, address = email) => s.q.insert(staffRole)
    .values({ email: address, role, set_by: "admin", set_at: at });
  const assign = (role: string) => s.q.insert(projectRole)
    .values({ initiative_key: key, email, role, assigned_by: "admin", assigned_at: at });
  const identity = (name: string, google_sub = "sam") => s.q.insert(signinPerson)
    .values({ name, email, google_sub, hd: "example.test", created_at: at, last_signin_at: at });
  await assign("pm");
  await company("pm");
  await identity("Sam Lee");
  const view = { initiative: key, release: "R1", workspace: "live" as const, smoke: false,
    area: "scoping" as const, checks: ["check-1", "overlap", "cost", "recheck"].map(check) };
  return { s, company, assign, identity, view };
}

test("one employment lookup covers all matching roles and exposes names only", async () => {
  const { s, view, company, assign } = await fixture();
  await company("architect");
  await company("ceo");
  await company("io");
  const intake = { ...view, area: "intake" as const, checks: [check("budget")] };
  expect(await checkActors(s, intake, active)).toMatchObject({ noSponsor: true, names: { PM: "Sam Lee" } });
  expect(await checkActors(s, { ...intake, smoke: true }, active)).toEqual({ hold: false, noSponsor: true });
  await assign("sponsor");
  expect(await checkActors(s, { ...intake, smoke: true }, active)).toEqual({ hold: false, noSponsor: false });
  await assign("business_owner");
  let calls = 0;
  const result = await checkActors(s, view, { async employment() { calls++; return "active"; } });
  expect(calls).toBe(1);
  expect(result.names).toEqual({ PM: "Sam Lee", Architect: "Sam Lee" });
  expect(JSON.stringify(result)).not.toContain(email);
  expect((await checkActors(s, { ...view, area: "intake", hold: true,
    checks: ["sensitive", "budget"].map(check) }, active)).names)
    .toEqual({ IO: "Sam Lee", Sponsor: "Sam Lee" });
  expect((await checkActors(s, { ...view, checks: [{ ...check("check-9"), gaps: ["Missing fallback owner"] }] }, active)).names)
    .toEqual({ "Business owner": "Sam Lee" });
});

test("missing or ended appointments, conflicting holders and inactive PM membership stay unnamed", async () => {
  const { s, view, company } = await fixture();
  const { staffRole, projectRole } = s.t;
  expect((await checkActors(s, view, active)).names).toEqual({ PM: "Sam Lee" });
  await company("architect");
  await company("architect", "other@example.test");
  await s.q.update(staffRole).set({ ended_at: at }).where(eq(staffRole.role, "pm"));
  expect((await checkActors(s, view, active)).names).toBeUndefined();
  await company("pm");
  await s.q.update(projectRole).set({ ended_at: at }).where(eq(projectRole.role, "pm"));
  expect((await checkActors(s, view, active)).names).toBeUndefined();
});

test("foreign releases, workspace mismatches, other initiatives and smoke never borrow project names", async () => {
  const { s, view } = await fixture();
  const other = await createInitiative(s, { title: "Other", business: "Services", workspace: "test" });
  await openRelease(s, other.key, { stage: 3 });
  for (const change of [{ release: "R2" }, { release: other.key + "/R1" }, { workspace: "test" as const },
    { initiative: other.key, workspace: "test" as const }, { smoke: true }]) {
    expect((await checkActors(s, { ...view, ...change }, active)).names).toBeUndefined();
  }
  await s.q.update(s.t.initiative).set({ smoke_run_id: "practice" }).where(eq(s.t.initiative.key, view.initiative));
  expect((await checkActors(s, view, active)).names).toBeUndefined();
});

test("unknown employment, directory errors and unsafe or ambiguous profiles fall back to role", async () => {
  const { s, view, identity } = await fixture();
  for (const status of ["unknown", "suspended"] as const)
    expect((await checkActors(s, view, { employment: async () => status })).names).toEqual({});
  expect((await checkActors(s, view, { async employment() { throw new Error("offline"); } })).names).toEqual({});
  const p = s.t.signinPerson;
  for (const name of [" ", email, "person:123", "123", "PRJ-14"]) {
    await s.q.update(p).set({ name }).where(eq(p.email, email));
    expect((await checkActors(s, view, active)).names).toEqual({});
  }
  await s.q.update(p).set({ name: "Sam" }).where(eq(p.email, email));
  await identity("Alex", "alex");
  expect((await checkActors(s, view, active)).names).toEqual({});
});
