import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { freezeSnapshot } from "../../cli/src/package-snapshot.ts";
import { openRelease } from "../../cli/src/releases.ts";
import { scopedGateView } from "../../cli/src/scoped-gate.ts";
import { appointGrant, revokeGrant } from "../../cli/src/staff.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { at, key } from "../../cli/test/staff-story.ts";
import { sessionPerson } from "../src/server/jasper/person.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";
import { writePlan, type PlanInput } from "../src/server/jasper/scoping-plans.ts";

test("only the assigned PM can revise live plans and only check nine changes", async () => {
  const store = sqliteStoreFor(freshDb());
  await setConfig(store, "jasper_signin_domain", "example.test");
  const { directory, personId, ownerId, doc } = await preparePackage(store);
  const business = "owner@example.test";
  const session = async (email: string) => ({
    person: (await sessionPerson(store, directory, email, "example.test"))!, smoke: false,
  });
  const pm = await session("manager@example.test");
  const viewer = await session(business);
  const { id: releaseId } = await openRelease(store, key, { stage: 3 });
  const release = releaseId.split("/")[1]!;
  const read = async (id = personId) => (await loadScoping(store, key, release, id))!;
  const baseline = await read();
  expect(baseline.plans).toEqual({ fallback: null, incident: null, fallbackRevision: 0, incidentRevision: 0, canEdit: true });
  const owner = "operator@example.test";
  const target = { initiative: key, release, workspace: "live", expected: 0 } as const;
  const fallback = { ...target, kind: "fallback", plan: {
    action: "Use paper", level: "Branch", afterStepThree: "Reconcile", owner,
  } } satisfies PlanInput;
  const incident = { ...target, kind: "incident", plan: {
    responsibleParty: "Branch", io: "Officer", deputyIo: "Deputy", operator: "Clerk",
    contain: "Disconnect", preserveEvidence: "Keep logs", routeToIo: "Call officer", noticeDecision: "Review",
  } } satisfies PlanInput;
  for (const denied of [null, viewer, { ...pm, smoke: true }, { ...pm, person: { personId, staff: null } }])
    expect((await writePlan(store, denied, incident)).error).toContain("assigned PM");
  expect((await writePlan(store, pm, { ...incident, workspace: "test" })).error).toContain("correct workspace");
  expect((await writePlan(store, pm, fallback)).error).toContain("business owner must appoint");
  expect((await read()).plans).toEqual(baseline.plans);
  const grant = await appointGrant(store, directory, business, { kind: "fallback_owner", releaseId, grantee: owner });
  expect(await writePlan(store, pm, fallback)).toEqual({ error: null });
  expect((await writePlan(store, pm, { ...fallback, plan: { ...fallback.plan, action: "Overwrite" } })).error).toContain("Reload");
  expect((await writePlan(store, pm, { ...fallback, expected: 1 })).error).toContain("already saved");
  expect(await writePlan(store, pm, incident)).toEqual({ error: null });
  const saved = await read(ownerId);
  expect(saved.plans).toEqual({ fallback: fallback.plan, incident: incident.plan, fallbackRevision: 1, incidentRevision: 1, canEdit: false });
  const nine = (view: typeof saved) => view.checks.find(c => c.id === "check-9")!.pass;
  expect(nine(baseline)).toBe(false);
  expect(nine(saved)).toBe(true);
  expect(saved.checks.filter((c, i) => !Bun.deepEquals(c, baseline.checks[i])).map(c => c.id)).toEqual(["check-9"]);
  const smoke = (await loadScoping(store, key, release))!;
  expect(smoke.plans).toBeUndefined();
  expect(smoke.checks).toEqual(baseline.checks);
  expect((await loadScoping(store, key, "R1", personId))?.plans?.fallbackRevision).toBe(0);

  await freezeSnapshot(store, { directory }, { personId }, { releaseId, doc, docVersion: 9 });
  const frozen = await scopedGateView(store, releaseId);
  expect(frozen.checks.find(c => c.id === "check-9")?.state).toBe("gaps");
  expect((await read()).plans?.canEdit).toBe(false);
  expect((await writePlan(store, pm, { ...incident, expected: 1, plan: { ...incident.plan, contain: "Change" } })).error)
    .toContain("unfrozen");
  expect((await read()).plans?.incidentRevision).toBe(1);
  await revokeGrant(store, directory, business, grant.id, "Rotate");
  expect(nine(await read())).toBe(false);
  expect((await read()).plans).toMatchObject({ fallback: null, fallbackRevision: 1 });
  await appointGrant(store, directory, business, { kind: "fallback_owner", releaseId, grantee: owner });
  expect(nine(await read())).toBe(true);
  await store.q.insert(store.t.scopingRecord).values({ release_id: releaseId, kind: "incident", key: "plan",
    revision: 2, record: "{", recorded_at: at, recorded_by: business });
  expect(nine(await read())).toBe(false);
  expect((await read()).plans).toMatchObject({ incident: null, incidentRevision: 2 });
  expect(await scopedGateView(store, releaseId)).toEqual(frozen);
});
