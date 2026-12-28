import { createItem } from "../src/items.ts";
import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { planAdd, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { packV2 } from "../src/pack-v2.ts";
import { moveRelease } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { assignEvidence, confirmEvidence, readScopingEvidence, type AssignInput } from "../src/scoping-evidence.ts";
import { setCompanyRole } from "../src/staff.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { linkNotice } from "./scoping-plans-story.ts";
import { at, ceo, key } from "./staff-story.ts";

export async function evidenceFixture(s: Store) {
  const fixture = await preparePackage(s);
  const { releaseId, personId, ownerId, directory, add, freeze } = fixture;
  const target = { initiative: key, release: "R1", workspace: "live", key: "C-1" } as const;
  const question = await add("question", "When should we notify?");
  const inputs = [{ store: "question", key: question.key }];
  const assignment = { ...target, ownerPersonId: ownerId, inputs, expected: 0 };
  const snapshot = await freeze();
  await expect(assignEvidence(s, directory, personId, assignment)).rejects.toThrow("unfrozen");
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await refusePlan(s, { directory }, { personId: ownerId }, { releaseId, snapshotId: snapshot.id, reason: "Review evidence" });
  await s.q.insert(s.t.initiativeRelease).values({ id: key + "/R2", initiative_key: key, seq: 2,
    stage: 3, state: "active", opened_at: at, stage_entered_at: at });
  const doc = await createItem(s, { type: "reference", title: "Notice", projectId: "intake" });
  const link = () => linkNotice(s, releaseId, doc, 1);
  return { ...fixture, doc, target, assignment, link, question };
}

export async function evidenceStory(s: Store) {
  const { releaseId, personId, ownerId, directory, doc, question, target, assignment, link } = await evidenceFixture(s);
  await link();
  await setCompanyRole(s, directory, ceo, "pm", "owner@example.test");
  const smoke = await createSigninSession(s, { google_sub: "jasper-smoke", name: "Smoke", email: "smoke@example.test", hd: "example.test" }, "smoke");
  const other = await planAdd(s, { initiative: key, release: "R2", project: "intake", kind: "question", title: "Other window" });
  const { scopingRecord: a, evidenceConfirmation: c, staffRecord: r, processRevision: p } = s.t;
  const rule = { store: "staff-rule", key: "SR-4" };
  const process = { store: "process", key: "current" };
  await s.q.insert(r).values({ release_id: releaseId, rule: "SR-4", revision: 1,
    evidence: JSON.stringify({ applicability: "unused", dates: {}, corrected: [], deleted: [] }) });
  const append = (revision: number) => s.q.insert(p).values({ release_id: releaseId, revision, shared_revision: revision,
    evidence: JSON.stringify({ steps: [], exceptions: [], noExceptions: true, handoffs: [], noHandoffs: true, fields: [] }),
    recorded_at: at, recorded_by: "person:" + personId });
  await append(1);
  const read = async (d = directory) => (await readScopingEvidence(s, d, releaseId,
    await packV2(s, { initiative: key, release: "R1" }), ownerId, true)).rows.find(row => row.key === target.key)!;
  const assign = (patch: Partial<AssignInput> = {}, who = personId) => assignEvidence(s, directory, who, { ...assignment, ...patch });
  const shown = async () => {
    const { expected, seq, inputs } = await read();
    return { ...target, expected, seq, inputs };
  };
  const counts = async () => [(await s.q.select().from(a)).length, (await s.q.select().from(c)).length];
  async function refuse(save: () => Promise<unknown>) {
    const before = await counts();
    await expect(save()).rejects.toThrow();
    expect(await counts()).toEqual(before);
  }
  const inactive = { employment: async (email: string) => email.startsWith("owner") ? "suspended" as const : "active" as const };
  await refuse(() => assign({}, ownerId));
  await refuse(() => assign({}, smoke));
  await refuse(() => assign({ ownerPersonId: smoke }));
  await refuse(() => assignEvidence(s, inactive, personId, assignment));
  await refuse(() => assign({ workspace: "test" }));
  await refuse(() => assign({ key: "P-99" }));
  await refuse(() => assign({ inputs: [{ store: "question", key: other.key }] }));
  await refuse(() => assign({ inputs: [rule, rule] }));
  async function race(save: () => Promise<void>) {
    const results = await Promise.allSettled([save(), save()]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  }
  await race(() => assign());
  expect(await counts()).toEqual([1,0]);
  await refuse(() => assign({ ownerPersonId: personId }));
  await refuse(() => assign({ expected: 1 }));
  const first = await shown();
  await refuse(() => confirmEvidence(s, inactive, ownerId, first));
  await refuse(() => confirmEvidence(s, directory, smoke, first));
  await refuse(() => confirmEvidence(s, directory, personId, first));
  await refuse(() => confirmEvidence(s, directory, ownerId, { ...first, seq: 1 }));
  await refuse(() => confirmEvidence(s, directory, ownerId, { ...first, expected: 2 }));
  await refuse(() => confirmEvidence(s, directory, ownerId, { ...first, workspace: "test" }));
  await race(() => confirmEvidence(s, directory, ownerId, first));
  expect(await counts()).toEqual([1,1]);
  expect((await read()).changedSinceValidation).toBe(false);
  const repeat = await shown();
  await refuse(() => confirmEvidence(s, directory, ownerId, repeat));
  expect((await read(inactive)).changedSinceValidation).toBe(true);
  expect((await read({ employment: async () => { throw new Error("offline"); } })).changedSinceValidation).toBe(true);
  const reconfirm = async (who = ownerId) => {
    expect((await read()).changedSinceValidation).toBe(true);
    await confirmEvidence(s, directory, who, await shown());
    expect((await read()).changedSinceValidation).toBe(false);
  };
  await planSet(s, question.id, { expect: 1, title: "Which window?" });
  await refuse(() => confirmEvidence(s, directory, ownerId, repeat));
  await reconfirm();
  const inputs = [...assignment.inputs, rule, process];
  await race(() => assign({ expected: 1, inputs }));
  await reconfirm();
  const [savedRule] = await s.q.select().from(r);
  for (const bad of [{ dates: [] }, { corrected: [null] }, { deleted: [42] }, { dates: { applicationEnd: "invalid" } },
    { applicability: "used", policy: { copies: [] } }, { retention: { until: "invalid" } }]) {
    await s.q.update(r).set({ evidence: JSON.stringify({ ...JSON.parse(savedRule!.evidence), ...bad }) });
    expect(await read()).toMatchObject({ changedSinceValidation: true, canConfirm: false });
  }
  await s.q.update(r).set({ revision: 2, evidence: savedRule!.evidence });
  await reconfirm();
  await append(2);
  await reconfirm();
  await assign({ expected: 2 });
  await reconfirm();
  await assign({ expected: 3, ownerPersonId: personId });
  await reconfirm(personId);
  const previousOwner = await shown();
  await assign({ expected: 4 });
  await refuse(() => confirmEvidence(s, directory, personId, previousOwner));
  await reconfirm();
  const latest = await read();
  await s.q.insert(c).values({ release_id: releaseId, evidence: target.key, seq: latest.seq + 1,
    against: "{}", confirmed_by: "person:" + ownerId, confirmed_at: at });
  await reconfirm();
  await s.q.insert(a).values({ release_id: releaseId, kind: "evidence", key: target.key, revision: 6,
    record: "{", recorded_by: "person:" + personId, recorded_at: at });
  expect(await read()).toMatchObject({ expected: 6, changedSinceValidation: true, canConfirm: false });
  await assign({ expected: 6 });
  await reconfirm();
  await linkNotice(s, releaseId, doc, 8, "old", "P-1");
  await assign({ key: "P-1" });
  const incomplete = (await readScopingEvidence(s, directory, releaseId,
    await packV2(s, { initiative: key, release: "R1" }), ownerId, true)).rows.find(row => row.key === "P-1")!;
  expect(incomplete).toMatchObject({ complete: false, inputs: [{ revision: 2 }], expected: 1, seq: 0 });
  await refuse(() => confirmEvidence(s, directory, ownerId, { ...target, key: incomplete.key,
    inputs: incomplete.inputs, expected: incomplete.expected, seq: incomplete.seq }));
  expect(await s.q.select().from(a).where(eq(a.release_id, key + "/R2"))).toHaveLength(0);
  expect(await s.q.select().from(c).where(eq(c.release_id, key + "/R2"))).toHaveLength(0);
}
