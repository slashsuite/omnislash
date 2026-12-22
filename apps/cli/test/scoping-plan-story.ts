import { expect } from "bun:test";
import { decisionsForItem } from "../src/decisions.ts";
import { eq } from "drizzle-orm";
import { planAdd, planRead } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { saveScoping } from "../../ob-dashboard/src/server/jasper/scoping-write.ts";
import { registerTestProject } from "./helpers.ts";
import { preparePackage } from "./package-snapshot-story.ts";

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
  await expect(save("risk", {}, answer)).rejects.toThrow("Invalid Scoping fields");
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
  await s.q.update(s.t.planningDetail).set({ initiative: "PRJ-15" });
  await expect(save("risk", held)).rejects.toThrow("single tracker");
  await s.q.update(s.t.planningDetail).set({ initiative: target.initiative });
  const other = await planAdd(s, { initiative: target.initiative, release: "R2", project: "intake", kind: "scope", title: "Elsewhere" });
  await expect(save("requirement", { ...held, scope: other.key, priority: "must" })).rejects.toThrow();
  await expect(save("scope", { scope_state: "in" }, { id: other.id, expect: 1 })).rejects.toThrow();
  await registerTestProject(s, { name: "elsewhere", kind: "home" });
  const item = s.t.item;
  await s.q.update(item).set({ project_id: "elsewhere" }).where(eq(item.id, other.id));
  await expect(save("risk", held)).rejects.toThrow("single tracker");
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
  await s.q.update(s.t.project).set({ status: "moving" }).where(eq(s.t.project.id, "intake"));
  await expect(save("risk", held)).rejects.toThrow("moving");
}
