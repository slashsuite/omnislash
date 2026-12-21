import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { freezeChecks } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "../src/db/store.ts";
import { jasperFacts } from "../src/release-facts.ts";
import { setReleaseState } from "../src/releases.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { readScopingPlans, saveScopingPlan } from "../src/scoping-plans.ts";
import { setCompanyRole, appointGrant, assignProjectRole, bootstrapCeo, revokeGrant, type StaffDirectory } from "../src/staff.ts";
import { at, ceo, initiative, key, sponsor } from "./staff-story.ts";

export async function scopingPlansStory(s: Store) {
  const business = "head@example.test", owner = "operator@example.test";
  const fallback = { action: "Use paper", level: "Branch", afterStepThree: "Reconcile", owner };
  const incident = {
    responsibleParty: "Branch", io: "Officer", deputyIo: "Deputy", operator: "Clerk",
    contain: "Disconnect", preserveEvidence: "Keep logs", routeToIo: "Call officer", noticeDecision: "Assess impact",
  };
  let suspended = false;
  const directory: StaffDirectory = {
    employment: async email => suspended && email === owner ? "suspended" :
      email.endsWith("@example.test") ? "active" : "unknown",
  };
  const releaseId = key + "/R1", other = key + "/R2", smoke = "TEST/R1";
  await initiative(s, key, 14);
  await s.q.insert(s.t.initiativeRelease).values({
    id: other, initiative_key: key, seq: 2, stage: 1, state: "active", opened_at: at, stage_entered_at: at,
  });
  await initiative(s, "TEST", 15);
  const t = s.t.initiative;
  await s.q.update(t).set({ workspace: "test", smoke_run_id: "synthetic" }).where(eq(t.key, "TEST"));
  await bootstrapCeo(s, directory, ceo);
  await assignProjectRole(s, directory, ceo, key, "sponsor", sponsor);
  await assignProjectRole(s, directory, sponsor, key, "business_owner", business);

  const insert = (kind: "fallback" | "incident", revision: number, value: unknown, id = releaseId, name = "plan") =>
    s.q.insert(s.t.scopingRecord).values({
      release_id: id, kind, key: name, revision, record: typeof value === "string" ? value : JSON.stringify(value),
      recorded_at: at, recorded_by: sponsor,
    });
  const base = jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
  const others = freezeChecks(base).filter(c => c.id !== "check-9");
  expect(others).toHaveLength(12);
  async function check(fallbackRevision: number, incidentRevision: number, hasFallback: boolean, hasIncident: boolean) {
    const result = await readScopingPlans(s, releaseId, directory);
    expect(result).toStrictEqual({
      fallbackRevision, incidentRevision, fallback: hasFallback ? fallback : null, incident: hasIncident ? incident : null,
      facts: {
        ...(hasFallback && { fallback: "Use paper", fallbackOwner: owner }),
        ...(hasIncident && { incidentPlan: "Disconnect" }),
      },
    });
    const checks = freezeChecks({ ...base, ...result.facts });
    expect(checks.find(c => c.id === "check-9")?.pass).toBe(hasFallback && hasIncident);
    expect(checks.filter(c => c.id !== "check-9")).toEqual(others);
  }

  await insert("fallback", 90, fallback, other);
  await insert("incident", 91, { ...incident, contain: "Test only" }, smoke);
  await insert("incident", 99, incident, releaseId, "draft");
  await check(0, 0, false, false);
  const pm = "manager@example.test";
  const signIn = (email: string) =>
    createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  const personId = await signIn(pm), businessId = await signIn(business);
  await setCompanyRole(s, directory, ceo, "pm", pm, at);
  await assignProjectRole(s, directory, sponsor, key, "pm", pm, at);
  const target = { initiative: key, release: "R1", workspace: "live", expected: 0 };
  const draft = { ...target, kind: "fallback", plan: fallback };
  const response = { ...target, kind: "incident", plan: incident };
  const save = (input: unknown, who = personId) => saveScopingPlan(s, directory, who, input);
  const rows = () => s.q.select().from(s.t.scopingRecord);
  async function reject(input: unknown, message?: string, who = personId) {
    const before = await rows();
    await expect(save(input, who)).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  }
  await reject(response, "Scoping");
  const r = s.t.initiativeRelease;
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, releaseId));
  await reject(draft, "owner");
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, other));
  const grant = { kind: "fallback_owner", releaseId, grantee: owner } as const;
  await expect(appointGrant(s, directory, sponsor, grant)).rejects.toThrow("Only the business owner");
  const appointment = await appointGrant(s, directory, business, grant);
  await reject(response, "owner", businessId);
  await reject({ ...draft, release: "R2", expected: 90, plan: { ...fallback, action: "Switch" } }, "owner");
  for (const patch of [
    { workspace: "test" }, { workspace: "other" }, { initiative: "PRJ-15" },
    { release: "R1 " }, { kind: "unknown" }, { expected: -1 }, { expected: 0.5 }, { expected: "0" },
    { recorded_at: at }, { personId }, { plan: fallback }, { plan: { ...incident, io: " Officer" } },
    { plan: { ...incident, extra: undefined } },
  ]) await reject({ ...response, ...patch });
  await reject({ ...draft, plan: { ...fallback, owner: owner.toUpperCase() } });
  const p = s.t.signinPerson;
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, personId));
  await reject(response, "Scoping");
  await s.q.update(p).set({ google_sub: pm }).where(eq(p.id, personId));
  await s.q.update(t).set({ smoke_run_id: "isolated" }).where(eq(t.key, key));
  await reject(response, "Scoping");
  await s.q.update(t).set({ smoke_run_id: null }).where(eq(t.key, key));
  const sensitive = { ...response, plan: { ...incident, noticeDecision: "1234567890" } };
  await reject(sensitive, "held");
  expect(await s.q.select().from(s.t.heldInput)).toMatchObject([{ target: releaseId + "/incident:other" }]);
  expect(await save(draft)).toEqual({ revision: 1 });
  const first = (await rows()).find(row => row.release_id === releaseId && row.kind === "fallback")!;
  expect(first.recorded_by).toBe("person:" + personId);
  expect(new Date(first.recorded_at).toISOString()).toBe(first.recorded_at);
  await check(1, 0, true, false);
  await reject(draft, "Stale");
  await reject({ ...draft, expected: 1, plan: Object.fromEntries(Object.entries(fallback).reverse()) }, "Duplicate");
  await insert("incident", 1, "{");
  await reject(response, "Stale");
  const repair = { ...response, expected: 1 };
  const results = await Promise.allSettled([save(repair), save(repair)]);
  expect(results.filter(x => x.status === "fulfilled")).toEqual([{ status: "fulfilled", value: { revision: 2 } }]);
  expect((await rows()).filter(row => row.release_id === releaseId && row.key === "plan")).toHaveLength(3);
  await reject({ ...response, expected: 2 }, "Duplicate");
  await check(1, 2, true, true);
  expect((await readScopingPlans(s, other, directory)).fallback).toBeNull();
  expect((await readScopingPlans(s, smoke, directory)).facts).toStrictEqual({ incidentPlan: "Test only" });
  const edit = { ...draft, expected: 1, plan: { ...fallback, level: "Regional" } };
  suspended = true;
  await reject(edit, "owner");
  await check(1, 2, false, true);
  suspended = false;

  let f = 1, i = 2;
  for (const bad of [
    { ...fallback, owner: owner.toUpperCase() }, { ...fallback, owner: " " + owner },
    { ...fallback, owner: "invalid" }, { ...fallback, level: " " }, { ...fallback, action: "Use paper " },
    { ...fallback, afterStepThree: null }, { ...fallback, extra: true }, [], "{",
  ]) {
    await insert("fallback", ++f, bad);
    await check(f, i, false, true);
  }
  expect(await save({ ...draft, expected: f })).toEqual({ revision: ++f });
  await check(f, i, true, true);
  for (const bad of [
    { ...incident, io: "" }, { ...incident, deputyIo: " Deputy" }, { ...incident, operator: 1 },
    { ...incident, noticeDecision: undefined }, { ...incident, extra: true }, null, "{",
  ]) {
    await insert("incident", ++i, bad);
    await check(f, i, true, false);
  }
  await insert("incident", ++i, incident);
  await check(f, i, true, true);
  const broken = { ...s, get q(): Store["q"] { throw new Error("storage unavailable"); } };
  await expect(readScopingPlans(broken, releaseId, directory)).rejects.toThrow("storage unavailable");
  await revokeGrant(s, directory, business, appointment.id, "Rotate");
  await check(f, i, false, true);
  await reject({ ...edit, expected: f }, "owner");
  const update = { ...response, expected: i, plan: { ...incident, contain: "Isolate" } };
  const snapshot = { id: "freeze", release_id: releaseId, n: 1, doc_item_id: "doc", doc_version: 1,
    frozen_by: pm, person_id: personId, frozen_at: at };
  await s.q.insert(s.t.packageSnapshot).values(snapshot);
  await reject(update, "Scoping");
  await reject({ ...sensitive, expected: i }, "Scoping");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(1);
  await s.q.insert(s.t.event).values({ ts: at, source: "jasper", type: "release.refused", actor: "person:" + businessId,
    payload: JSON.stringify({ release: releaseId, snapshot: snapshot.id, reason: "Revise" }) });
  expect(await save(update)).toEqual({ revision: ++i });
  expect(await save({ ...response, expected: i })).toEqual({ revision: ++i });
  expect(await s.q.select().from(s.t.packageSnapshot)).toEqual([snapshot]);
  await appointGrant(s, directory, business, grant);
  await check(f, i, true, true);
  await insert("incident", 2147483647, incident);
  await reject({ ...update, expected: 2147483647 }, "Invalid");
  i = 2147483647;
  await setReleaseState(s, releaseId, { from: "active", to: "closed", reason: "Complete" });
  await check(f, i, false, true);
}
