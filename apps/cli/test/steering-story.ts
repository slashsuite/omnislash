import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { openChecklist, POPIA } from "../src/popia.ts";
import { createInitiative, openRelease, setReleaseState } from "../src/releases.ts";
import { bootstrapCeo, setCompanyRole, type StaffDirectory } from "../src/staff.ts";
import { recordSteering, steeringList, type SteeringInput } from "../src/steering.ts";
import { stamps } from "./jasper-write-story.ts";
import { at, ceo, key, sponsor } from "./staff-story.ts";

export async function steeringStory(s: Store) {
  const directory: StaffDirectory = { employment: async () => "active" };
  const signIn = (email: string) => createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  const recorder = { personId: await signIn(sponsor) }, other = { personId: await signIn(ceo) };
  await bootstrapCeo(s, directory, ceo, at);
  await setCompanyRole(s, directory, ceo, "steering_recorder", sponsor, at);
  await createInitiative(s, { key, title: "Scheduling", business: "Operations" });
  const { id: releaseId } = await openRelease(s, key, { stage: 5 });
  const demo = await createInitiative(s, { title: "Practice", business: "Training", workspace: "test" });
  await openRelease(s, demo.key, { stage: 5 });
  const early = await openRelease(s, key, { stage: 3 });
  const paused = await openRelease(s, key, { stage: 5 });
  await setReleaseState(s, paused.id, { from: "active", to: "paused", reason: "On hold" });
  expect((await steeringList(s)).rows[0]?.popia).toBe("No checklist");
  const rel = { initiative: key, release: "R1" };
  const stamp = { recorded_by: sponsor, recorded_on: at };
  await s.q.insert(s.t.capability).values({ key: "calendar", name: "Calendar", provider_kind: "project", state: "active", created_at: at, updated_at: at, ...stamp });
  await s.q.insert(s.t.capabilityNeed).values({ capability: "calendar", ...rel, ...stamp });
  await openChecklist(s, rel, { email: sponsor, roles: ["pm"], session: true });
  expect(await steeringList(s)).toMatchObject({
    showing: "showing 1 of 1", total: 1, rows: [{ id: releaseId, subState: "steering", expectedN: 0,
      needs: 1, popia: Object.keys(POPIA).length + " open", valueAMonth: null, cost: null }],
  });
  const on = "2026-12-03", later = "2026-12-15";
  const save = (patch: Partial<SteeringInput>, caller = recorder) =>
    recordSteering(s, { directory }, caller, { releaseId, move: "start", on, expectedN: 0, ...patch });
  const d = s.t.steeringDecision;
  const log = () => s.q.select().from(d).orderBy(d.release_id);
  for (const nextReviewOn of [on, "2026-12-02"])
    await expect(save({ move: "wait", nextReviewOn })).rejects.toThrow("Next review must be after the move date");
  await expect(save({ move: "ceo" })).rejects.toThrow("Next deadline must be after the move date");
  await expect(save({}, other)).rejects.toThrow("Decision role required");
  for (const release of [early, paused])
    await expect(save({ releaseId: release.id })).rejects.toThrow("not active at Steering");
  expect(await log()).toEqual([]);
  await save({ move: "wait", nextReviewOn: later });
  const by = "person:" + recorder.personId;
  await expect(save({ expectedN: 1 })).rejects.toThrow("is steering_wait");
  await expect(save({})).rejects.toThrow("The decision changed; reload");
  expect(await stamps(s, by)).toEqual(["steering.wait"]);
  expect(await log()).toMatchObject([{ id: releaseId + "/S1", n: 1, from_state: "steering", to_state: "steering_wait",
    next_review_on: later, decided_by: by, decided_on: on, person_id: recorder.personId }]);
  const start = await openRelease(s, key, { stage: 5 });
  const dispute = await openRelease(s, key, { stage: 5 });
  await save({ releaseId: start.id });
  await save({ releaseId: dispute.id, move: "ceo", nextDeadline: later });
  expect(await log()).toMatchObject([{ to_state: "steering_wait" }, { to_state: "steering_started" },
    { to_state: "steering_dispute", deadline: later }]);
  expect((await steeringList(s)).rows).toHaveLength(3);
}
