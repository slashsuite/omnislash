import { createInitiative, openRelease } from "../src/releases.ts";
import { assignProjectRole, type StaffDirectory } from "../src/staff.ts";
import { ceo, sponsor } from "./staff-story.ts";
import { ensureTracker, scopingAccess } from "../src/scoping-plan.ts";
import { expect } from "bun:test";
import { decisionsForItem } from "../src/decisions.ts";
import { eq } from "drizzle-orm";
import { planAdd, planRead } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { saveScoping, scopingWrite } from "../../ob-dashboard/src/server/jasper/scoping-write.ts";
import { registerTestProject } from "./helpers.ts";
import { preparePackage } from "./package-snapshot-story.ts";

const trackerSetupError = "The planning items of this initiative are not in one tracker project. Ask an administrator to correct this.";

export async function emptyScoping(s: Store, directory: StaffDirectory, workspace: "live" | "test") {
  const { key } = await createInitiative(s, { workspace, title: "Shipping", business: "Store" });
  await assignProjectRole(s, directory, ceo, key, "sponsor", sponsor);
  await assignProjectRole(s, directory, sponsor, key, "pm", "manager@example.test");
  await openRelease(s, key, { stage: 3 });
  return { workspace, initiative: key, release: "R1" };
}

export async function scopingStory(s: Store) {
  const { directory, personId, ownerId, events, actor } = await preparePackage(s);
  const target = { initiative: "PRJ-14", release: "R1", workspace: "live" } as const;
  const save = (kind: string, fields: Record<string, string | boolean>, extra = {}, who = personId) =>
    saveScoping(s, directory, who, { ...target, kind, fields, ...extra });
  const question = await planAdd(s, { initiative: target.initiative, release: target.release, project: "intake", kind: "question", title: "When?", blocking: true });
  const answer = { id: question.id, expect: question.revision, resolution: "After dispatch" };
  await expect(save("question", {}, answer)).rejects.toThrow("frozen");
  const held = { title: "1234567890" };
  await expect(save("risk", held)).rejects.toThrow("frozen");
  await s.q.delete(s.t.packageSnapshot);
  await expect(save("question", {}, answer, ownerId)).rejects.toThrow("PM");
  await expect(save("question", {}, { ...answer, workspace: "test" })).rejects.toThrow();
  await expect(save("question", {}, { ...answer, expect: 2 })).rejects.toThrow("changed");
  await expect(save("question", {}, { ...answer, resolution: " " })).rejects.toThrow();
  await expect(save("question", { title: "Mixed" }, answer)).rejects.toThrow("Invalid Scoping fields");
  await expect(save("risk", {}, answer)).rejects.toThrow("changed");
  await expect(save("risk", held, {}, ownerId)).rejects.toThrow("PM");
  await expect(save("risk", held, { workspace: "test" })).rejects.toThrow();
  await expect(save("scope", { scope_state: "in" })).rejects.toThrow();
  await expect(save("risk", held, { project: "other" })).rejects.toThrow();
  await expect(save("risk", { ...held, release: "R2" })).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: "synthetic" });
  await expect(save("risk", held)).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: null });
  await s.q.update(s.t.initiativeRelease).set({ stage: 4 });
  await expect(save("question", {}, answer)).rejects.toThrow("unfrozen");
  await expect(save("risk", held)).rejects.toThrow();
  await s.q.update(s.t.initiativeRelease).set({ stage: 3 });
  const other = await planAdd(s, { initiative: target.initiative, release: "R2", project: "intake", kind: "scope", title: "Elsewhere" });
  await expect(save("requirement", { ...held, scope: other.key, priority: "must" })).rejects.toThrow();
  await expect(save("scope", { scope_state: "in" }, { id: other.id, expect: 1 })).rejects.toThrow();
  await registerTestProject(s, { name: "elsewhere", kind: "home" });
  const item = s.t.item;
  await s.q.update(item).set({ project_id: "elsewhere" }).where(eq(item.id, other.id));
  await expect(save("risk", held)).rejects.toHaveProperty("message", trackerSetupError);
  await s.q.update(item).set({ project_id: "intake" }).where(eq(item.id, other.id));
  // Move after preflight, when jasperWrite resolves its stamp. Neither transaction may proceed.
  for (const fields of [held, { title: "Ordinary risk" }]) {
    let calls = 0;
    await expect(saveScoping(s, { async employment() {
      if (++calls === 2) await s.q.update(s.t.initiativeRelease).set({ stage: 4 });
      return "active";
    } }, personId, { ...target, kind: "risk", fields })).rejects.toThrow("unfrozen");
    await s.q.update(s.t.initiativeRelease).set({ stage: 3 });
  }
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(0);
  expect(await events()).toHaveLength(0);
  expect(await planRead(s, question.id)).toEqual(question);
  await save("question", {}, answer);
  expect(await planRead(s, question.id)).toMatchObject({ status: "closed", revision: 2, resolution: answer.resolution });
  expect(await decisionsForItem(s, question.id)).toMatchObject([{ who: actor, to: "closed" }]);
  expect((await events()).map(e => JSON.parse(e.payload!).write)).toEqual(["plan.resolve"]);
  expect(await s.q.select().from(s.t.initiativeRelease)).toMatchObject([{ stage: 3 }]);
  expect(await s.q.select().from(s.t.packageSnapshot)).toHaveLength(0);
  expect(await s.q.select().from(s.t.snapshotSignature)).toHaveLength(0);
  const scope = await planRead(s, "PRJ-14:S1");
  await save("scope", { scope_state: "in" }, { id: scope.id, expect: 1 });
  expect((await planRead(s, scope.id)).scope_state).toBe("in");
  for (const [kind, fields] of [
    ["requirement", { priority: "must", scope: "S1", step: "2" }],
    ["criterion", { covers: "F1" }],
    ["question", { test: "AC1", blocking: false }],
    ["risk", { blocking: true }],
  ] as const) {
    const row = await save(kind, { ...fields, title: kind, owner: "Test PM", due: "2027-01-01" });
    const edit = { id: row.id, expect: 1 };
    await save(kind, { title: "Changed", owner: "", due: "" }, edit);
    expect(await planRead(s, row.id)).toMatchObject({ revision: 2, owner: null, due: null, title: "Changed" });
    await expect(save(kind, held, edit)).rejects.toThrow("changed");
  }
  expect((await events()).map(e => e.actor)).toEqual(Array(10).fill(actor));
  await expect(save("risk", held)).rejects.toThrow("held");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(1);
  const competing = await Promise.allSettled(["in", "out"].map(scope_state =>
    save("scope", { scope_state }, { id: scope.id, expect: 2 })));
  expect(competing.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect((await planRead(s, scope.id)).revision).toBe(3);
  const snapshot = (await s.q.select().from(s.t.project)).map(p => p.id);
  expect(snapshot).not.toContain("jasper-live");
  for (const workspace of ["live", "test"] as const) {
    const fresh = await emptyScoping(s, directory, workspace);
    const tracker = "jasper-" + workspace;
    expect(await scopingAccess(s, directory, personId, fresh)).toEqual({ project: tracker });
    const add = (title: string, who = personId, patch = {}) => save("scope", { title }, { ...fresh, ...patch }, who);
    await s.q.insert(s.t.packageSnapshot).values({ id: "snapshot", release_id: fresh.initiative + "/R1", n: 1,
      doc_item_id: scope.id, doc_version: 1, frozen_by: actor, person_id: personId, frozen_at: new Date().toISOString() });
    await expect(add("Area")).rejects.toThrow("frozen");
    await s.q.delete(s.t.packageSnapshot);
    await expect(add("Area", ownerId)).rejects.toThrow("PM");
    await expect(add("Area", personId, { workspace: workspace === "live" ? "test" : "live" })).rejects.toThrow("PM");
    await expect(add(held.title)).rejects.toThrow("held");
    await expect(add("4111 1111 1111 1111")).rejects.toThrow("payment card");
    await expect(add("   ")).rejects.toThrow();
    expect(await s.q.select().from(s.t.project).where(eq(s.t.project.id, tracker))).toHaveLength(0);
    const p = s.t.project;
    const alias = "another-" + workspace;
    const session = { person: { personId, staff: true }, smoke: false };
    for (const existing of [false, true]) {
      if (existing) await ensureTracker(s, workspace);
      await s.q.insert(p).values({ id: alias, name: tracker, kind: "side", created_at: new Date().toISOString() });
      const before = await events();
      await expect(ensureTracker(s, workspace)).rejects.toHaveProperty("message", trackerSetupError);
      expect(await scopingWrite(s, directory, session, { ...fresh, kind: "scope", fields: { title: "Area" } }))
        .toEqual({ error: trackerSetupError, stale: true });
      expect((await scopingAccess(s, directory, personId, fresh)).error).toBe(trackerSetupError);
      expect(await s.q.select().from(p).where(eq(p.id, tracker))).toHaveLength(existing ? 1 : 0);
      expect(await s.q.select().from(s.t.planningDetail).where(eq(s.t.planningDetail.initiative, fresh.initiative))).toHaveLength(0);
      expect(await events()).toEqual(before);
      const ordinary = await save("decision", { title: "Keep existing binding" });
      expect((await planRead(s, ordinary.id)).project).toBe("intake");
      await s.q.delete(p).where(eq(p.id, alias));
    }
    await s.q.delete(p).where(eq(p.id, tracker));
    for (const key of ["S1", "S2"]) {
      const row = await add("Area");
      expect(await planRead(s, row.id)).toMatchObject({ project: tracker, key, scope_state: null });
    }
  }
  const { packageSnapshot: frozen } = s.t;
  const guarded = async (kind: string, fields: Record<string, string>, extra: { id?: string; expect?: number; open?: boolean; resolution?: string }) => {
    const before = await events();
    await expect(save(kind, fields, extra, ownerId)).rejects.toThrow("PM");
    await expect(save(kind, fields, { ...extra, workspace: "test" })).rejects.toThrow("PM");
    await expect(save(kind, fields, { ...extra, expect: 99 })).rejects.toThrow(extra.id ? "changed" : "Invalid");
    await s.q.insert(frozen).values({ id: "snapshot", release_id: target.initiative + "/R1", n: 1,
      doc_item_id: scope.id, doc_version: 1, frozen_by: actor, person_id: personId, frozen_at: new Date().toISOString() });
    await expect(save(kind, fields, extra)).rejects.toThrow("frozen");
    await s.q.delete(frozen);
    expect(await events()).toEqual(before);
    return save(kind, fields, extra);
  };
  for (const kind of ["scope", "decision", "signoff"]) {
    const { id } = await guarded(kind, { title: kind }, {});
    await guarded(kind, { title: "Corrected" }, { id, expect: 1 });
    expect(await planRead(s, id)).toMatchObject({ title: "Corrected", revision: 2, project: "intake" });
  }
  const risk = await save("risk", { title: "Stock", blocking: true });
  for (const [kind, id] of [["risk", risk.id], ["question", question.id]] as const) {
    await expect(save(kind, {}, { id, expect: 1, open: false })).rejects.toThrow("Invalid");
    await expect(save(kind, {}, { id, expect: 1, resolution: "Mixed", open: true })).rejects.toThrow("Invalid");
    if (kind === "risk") {
      await expect(save(kind, {}, { id, expect: 1, resolution: held.title })).rejects.toThrow("held");
      await guarded(kind, {}, { id, expect: 1, resolution: "Restocked" });
      expect((await planRead(s, id)).resolution).toBe("Restocked");
    }
    await guarded(kind, {}, { id, expect: 2, open: true });
    expect(await planRead(s, id)).toMatchObject({ status: "open", blocking: 1, resolution: null });
  }
  await s.q.update(s.t.project).set({ status: "moving" }).where(eq(s.t.project.id, "intake"));
  await expect(save("risk", held)).rejects.toThrow("moving");
}
