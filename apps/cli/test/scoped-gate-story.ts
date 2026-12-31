import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { POPIA } from "../src/popia.ts";
import { planAdd } from "../src/commands/plan.ts";
import { createItem } from "../src/items.ts";
import { ensureTracker, trackerId } from "../src/scoping-plan.ts";
import { listSnapshots, showSnapshot } from "../src/package-snapshot.ts";
import { moveRelease } from "../src/releases.ts";
import { refusePlan, scopedGateView, snapshotChecks } from "../src/scoped-gate.ts";
import { setCompanyRole } from "../src/staff.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { at, ceo, initiative, key } from "./staff-story.ts";

// The same four the Scoping page marks; the other checks show their real gaps on both pages.
const UNRECORDED = ["check-7", "check-8", "check-10", "recheck"];
const ORDER = ["check-1", "check-2", "check-3", "check-4", "check-5", "check-6", "check-7", "check-8", "check-9", "check-10", "overlap", "recheck", "cost"];

export async function prepareGate(s: Store, beforeFreeze?: (p: Awaited<ReturnType<typeof preparePackage>>) => Promise<void>) {
  const prepared = await preparePackage(s);
  await beforeFreeze?.(prepared);
  await prepared.freeze();
  await moveRelease(s, prepared.releaseId, { fromStage: 3, toStage: 4 });
  return prepared;
}

function passingChecksCase() {
  const plan = (key: string, content: Record<string, unknown>) => ({ source: "planning", key, content });
  const evaluate = (status: string | null = null, scope = "in") => snapshotChecks([
    plan("S1", { kind: "scope", scope_state: scope }),
    plan("F1", { kind: "requirement", scope_state: status, priority: "must", scope_key: "S1", owner: "pm", step: 1 }),
    plan("AC1", { kind: "criterion", covers: "F1" }),
    plan("Q1", { kind: "question", status: "open", blocking: 0, owner: "pm", due: "2027-01-01", test_key: "AC1" }),
    plan("K1", { kind: "risk", status: "resolved", blocking: 1 }),
    ...Object.keys(POPIA).map(key => ({ source: "popia", key, content: { discovery: 1, decision: "cleared" } })),
  ]);
  const checks = evaluate();
  for (const status of ["proposed", "to_confirm", "confirmed"]) expect(evaluate(status)).toEqual(checks);
  expect(evaluate(null, "proposed").find(c => c.id === "check-2")).toMatchObject({ state: "gaps", gaps: ["S1 needs In or Out"] });
  for (const id of ["check-1", "check-2", "check-3", "check-4", "check-6"])
    expect(checks.find(c => c.id === id)).toMatchObject({ state: "pass", gaps: [] });
}

export async function scopedGateStory(s: Store) {
  const { id, releaseId, directory, personId, ownerId } = await prepareGate(s);
  const release = () => s.q.select().from(s.t.initiativeRelease).where(eq(s.t.initiativeRelease.id, releaseId)).then(r => r[0]!);
  const events = (type: string) => s.q.select().from(s.t.event).where(eq(s.t.event.type, type));

  const checks = snapshotChecks((await showSnapshot(s, id)).items);
  expect(checks.map(c => c.id)).toEqual(ORDER);
  const by = (cid: string) => checks.find(c => c.id === cid)!;
  expect(by("check-1")).toMatchObject({ state: "pass", note: "Sources are not recorded yet." });
  expect(by("check-2").state).toBe("gaps");
  expect(by("check-3").state).toBe("gaps");
  expect(by("check-3").gaps).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(n => `F${n} has no acceptance criteria`));
  expect(by("check-6").state).toBe("gaps");
  for (const cid of UNRECORDED) expect(by(cid)).toMatchObject({ state: "not_recorded", gaps: [] });
  for (const cid of ["check-5", "check-9", "overlap", "cost"]) expect(by(cid).state).toBe("gaps");

  for (const check of snapshotChecks([]).filter(c => ["check-2", "check-3", "check-4", "check-6"].includes(c.id)))
    expect(check.state).toBe("not_recorded");
  passingChecksCase();

  const view = await scopedGateView(s, releaseId);
  expect(view.atGate).toBeTrue();
  expect(view.snapshot).toMatchObject({ id, n: 9, item_count: 43 });
  expect(view.popia).toHaveLength(14);
  for (const row of view.popia)
    for (const field of ["evidence", "exception_evidence", "reason", "decided_by"]) expect(row).not.toHaveProperty(field);
  expect(view.groups.map(g => g.kind)).toEqual(["scope", "requirement", "criterion", "question", "risk"]);
  await expect(scopedGateView(s, key + "/R2")).rejects.toThrow("no release");

  const input = { releaseId, snapshotId: id, reason: "The scope is not settled" };
  const refused = async (caller: Parameters<typeof refusePlan>[2], patch: object, message: string) => {
    await expect(refusePlan(s, { directory }, caller, { ...input, ...patch })).rejects.toThrow(message);
    expect((await release()).stage).toBe(4);
    expect(await events("release.refused")).toHaveLength(0);
  };
  await refused({ personId: ownerId }, { reason: "" }, "A reason is required");
  await refused({ personId: ownerId }, { reason: "   " }, "A reason is required");
  await refused({ by: "admin" }, {}, "release.refuse_plan is a decision and needs a signed-in person");
  await refused({ personId }, {}, "Decision role required");
  await refused({ personId: ownerId }, { snapshotId: releaseId + "/S-8" }, "is not the newest snapshot");

  expect(await refusePlan(s, { directory }, { personId: ownerId }, input)).toMatchObject({ stage: 3 });
  const [event] = await events("release.refused");
  expect(JSON.parse(event!.payload!)).toMatchObject({ release: releaseId, snapshot: id, reason: input.reason });
  const writes = (await events("jasper.write")).map(e => JSON.parse(e.payload!).write);
  expect(writes.filter(w => w === "release.refuse_plan")).toHaveLength(1);
  await expect(refusePlan(s, { directory }, { personId: ownerId }, input)).rejects.toThrow("cannot move to 3");

  const io = "io@example.test";
  const ioId = await createSigninSession(s, { google_sub: io, email: io, name: io, hd: "example.test" }, io);
  await setCompanyRole(s, directory, ceo, "io", io, at);
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  expect(await refusePlan(s, { directory }, { personId: ioId }, input)).toMatchObject({ stage: 3 });
  expect(await events("release.refused")).toHaveLength(2);
  await crossedDocuments(s, personId);
}

async function crossedDocuments(s: Store, personId: number) {
  const { initiative: initiatives, initiativeRelease: release, item, packageSnapshot, project } = s.t;
  async function fixture(workspace: "live" | "test") {
    const projectId = trackerId(workspace);
    await ensureTracker(s, workspace);
    const code = (workspace === "test" ? "TEST" : "PRJ") + "-1";
    await initiative(s, code, 1);
    await s.q.update(initiatives).set({ workspace }).where(eq(initiatives.key, code));
    const releaseId = code + "/R1";
    expect(await listSnapshots(s, releaseId)).toEqual([]);
    expect((await scopedGateView(s, releaseId)).snapshot).toBeNull();
    const doc = await createItem(s, { type: "reference", projectId, title: "Package" });
    const ref = (workspace === "test" ? "LOCAL" : "FIXTURE") + "-1";
    await s.q.update(item).set({ ref }).where(eq(item.id, doc));
    const add = (n: number, document: string) => s.q.insert(packageSnapshot).values({
      id: releaseId + "/S-" + n, release_id: releaseId, n, doc_item_id: document, doc_version: 1,
      frozen_by: "person:" + personId, frozen_at: at, person_id: personId,
    });
    await add(1, doc);
    expect((await listSnapshots(s, releaseId))[0]?.doc_ref).toBeNull();
    const plan = await planAdd(s, { project: projectId, initiative: code, release: "R1", kind: "scope", title: "Scope" });
    expect((await scopedGateView(s, releaseId)).snapshot).toMatchObject({ n: 1, doc_ref: ref });
    return { releaseId, doc, ref, add, code, projectId, plan };
  }
  const test = await fixture("test"), live = await fixture("live");
  await test.add(2, live.doc);
  const history = () => listSnapshots(s, test.releaseId);
  const rows = await history();
  const view = await scopedGateView(s, test.releaseId);
  expect([rows.map(row => row.doc_ref), view.snapshot?.doc_ref]).toEqual([[null, test.ref], null]);
  expect(view.snapshot).toMatchObject({ n: 2, doc_version: 1, item_count: 0 });
  const hidden = async () => expect((await history()).map(row => row.doc_ref)).toEqual([null, null]);
  await s.q.update(item).set({ type: "task" }).where(eq(item.id, test.doc));
  await hidden();
  await s.q.update(item).set({ type: "reference" }).where(eq(item.id, test.doc));
  await s.q.update(initiatives).set({ seq: 2 }).where(eq(initiatives.key, test.code));
  expect((await history())[1]?.doc_ref).toBe(test.ref);
  await s.q.update(initiatives).set({ workspace: "live" }).where(eq(initiatives.key, test.code));
  await hidden();
  await s.q.update(initiatives).set({ workspace: "test", seq: 1 }).where(eq(initiatives.key, test.code));
  await s.q.update(release).set({ seq: 2 }).where(eq(release.id, test.releaseId));
  await hidden();
  await s.q.update(release).set({ seq: 1 }).where(eq(release.id, test.releaseId));
  await s.q.update(item).set({ project_id: live.projectId }).where(eq(item.id, test.plan.id));
  await hidden();
  await s.q.update(item).set({ project_id: test.projectId }).where(eq(item.id, test.plan.id));
  await s.q.update(project).set({ git_remote: "unexpected" }).where(eq(project.id, test.projectId));
  await hidden();
  await s.q.update(project).set({ git_remote: null }).where(eq(project.id, test.projectId));
  expect((await history())[1]?.doc_ref).toBe(test.ref);
  await s.q.insert(project).values({ id: "duplicate", name: test.projectId, kind: "side", created_at: at });
  await hidden();
}
