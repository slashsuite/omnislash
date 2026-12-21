import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { freezeChecks } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "../src/db/store.ts";
import { jasperFacts } from "../src/release-facts.ts";
import { setReleaseState } from "../src/releases.ts";
import { readScopingPlans } from "../src/scoping-plans.ts";
import { appointGrant, assignProjectRole, bootstrapCeo, revokeGrant, type StaffDirectory } from "../src/staff.ts";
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
  await insert("fallback", 1, fallback);
  await insert("incident", 2, incident);
  await check(1, 2, false, true);
  const grant = { kind: "fallback_owner", releaseId, grantee: owner } as const;
  await expect(appointGrant(s, directory, sponsor, grant)).rejects.toThrow("Only the business owner");
  const appointment = await appointGrant(s, directory, business, grant);
  await check(1, 2, true, true);
  expect((await readScopingPlans(s, other, directory)).fallback).toBeNull();
  expect((await readScopingPlans(s, smoke, directory)).facts).toStrictEqual({ incidentPlan: "Test only" });
  suspended = true;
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
  await insert("fallback", ++f, fallback);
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
  await appointGrant(s, directory, business, grant);
  await check(f, i, true, true);
  await setReleaseState(s, releaseId, { from: "active", to: "closed", reason: "Complete" });
  await check(f, i, false, true);
}
