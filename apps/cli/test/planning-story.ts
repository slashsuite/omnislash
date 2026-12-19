import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { planAdd, planList, planRead, planReopen, planResolve, planSet } from "../src/commands/plan.ts";
import { openItemsFor } from "../src/commands/status.ts";
import { eventsForItemFor } from "../src/events.ts";
import { createItem, deleteItem, editItem, queryItems } from "../src/items.ts";
import { closeItem, repairItem, startItem, transitionTo } from "../src/workflow.ts";
import { listWorklist, nextWorklist } from "../src/worklist.ts";
import { registerTestProject } from "./helpers.ts";

export async function planningStory(store: Store) {
  const project = "intake";
  await registerTestProject(store, { name: project, kind: "home" });
  await registerTestProject(store, { name: "second", kind: "home" });
  const initiative = "PRJ-14";
  const release = "R1";
  const add = (kind: string, fields = {}) => planAdd(store, { initiative, release, project, kind, title: kind, ...fields });
  const read = (key: string) => planRead(store, initiative + ":" + key);
  const list = (kind: string) => planList(store, { initiative, release, kind });
  for (let i = 1; i <= 7; i++) await add("scope", { scope_state: i <= 5 ? "in" : "out" });
  for (let i = 1; i <= 9; i++) {
    await add("requirement", {
      priority: i <= 4 ? "must" : i <= 6 ? "should" : "could",
      ...(i <= 6 ? { scope: "S" + Math.min(i, 5), owner: "PM", step: i === 5 ? 2 : 1 } : {}),
    });
  }
  const targets = [1, 1, 2, 2, 3, 3, 4, 4, 4, 5, 5, 6, 6].map(n => "F" + n);
  for (const covers of targets) await add("criterion", { covers });
  for (let i = 1; i <= 4; i++) await add("question");
  const q5 = await add("question", { blocking: false, owner: "PM", due: "2027-02-20", test: "AC12" });
  const q4 = await read("Q4");
  const resolution = "WhatsApp intake is out of scope (S6)";
  expect(q4.blocking).toBe(1);
  await planResolve(store, q4.id, resolution);
  expect(await read("Q4")).toMatchObject({ status: "closed", resolution });
  expect((await list("question")).map(r => r.key)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q5"]);
  expect(await read("Q5")).toMatchObject({ blocking: 0, owner: "PM", due: "2027-02-20", test_key: "AC12" });
  expect((await list("scope")).map(r => r.scope_state)).toEqual(["in", "in", "in", "in", "in", "out", "out"]);
  expect((await list("requirement")).map(r => r.priority)).toEqual(["must", "must", "must", "must", "should", "should", "could", "could", "could"]);
  expect((await list("criterion")).map(r => r.covers)).toEqual(targets);
  expect(await read("F5")).toMatchObject({ step: 2, scope_key: "S5" });
  const risk = await add("risk");
  expect(risk).toMatchObject({ key: "RK1", blocking: 1 });
  expect((await add("decision")).key).toBe("D1");
  expect((await add("signoff")).key).toBe("SO1");
  expect(await queryItems(store, { type: "decision" })).toHaveLength(0);
  const task = await createItem(store, { type: "task", title: "Build intake", projectId: project });
  for (const items of [await queryItems(store, { open: true }), (await nextWorklist(store)).items,
    await openItemsFor(store), (await listWorklist(store, { open: true })).items]) {
    expect(items.map(r => r.id)).toEqual([task]);
  }
  const f3 = { key: "F3", priority: "must" };
  await expect(add("requirement", { ...f3, release: "R2" })).rejects.toThrow("F3");
  expect((await add("requirement", { ...f3, initiative: "PRJ-15" })).key).toBe("F3");
  for (const covers of ["F99", "S1"]) await expect(add("criterion", { covers })).rejects.toThrow(covers);
  await expect(add("criterion", { initiative: "PRJ-15", covers: "F1" })).rejects.toThrow("F1");
  await expect(add("question", { test: "F1" })).rejects.toThrow("F1");
  await expect(add("requirement", { priority: "must", scope: "S99" })).rejects.toThrow("S99");
  await expect(add("question", { priority: "must" })).rejects.toThrow("priority");
  await expect(add("requirement")).rejects.toThrow("priority");
  await expect(add("criterion")).rejects.toThrow("covers");
  await expect(add("question", { project: "second" })).rejects.toThrow(project);
  await expect(createItem(store, { type: "planning", title: "bare" })).rejects.toThrow("ob plan add");
  for (const action of [closeItem, startItem, deleteItem]) await expect(action(store, q5.id)).rejects.toThrow("ob plan");
  await expect(transitionTo(store, q5.id, "closed")).rejects.toThrow("ob plan");
  await expect(repairItem(store, q5.id, "closed", "repair")).rejects.toThrow("ob plan");
  await expect(editItem(store, q5.id, { projectId: "second" })).rejects.toThrow("ob plan");
  await expect(planResolve(store, q5.id, "")).rejects.toThrow("resolution");
  await expect(planResolve(store, (await read("F1")).id, "done")).rejects.toThrow("questions");
  await expect(planSet(store, (await read("AC1")).id, { clear: ["covers"] })).rejects.toThrow("covers");
  for (const field of ["key", "initiative", "kind"]) await expect(planSet(store, q5.id, { [field]: "x" })).rejects.toThrow(field);
  expect(await planSet(store, q5.id, { clear: ["owner", "due", "test"] })).toMatchObject({ owner: null, due: null, test_key: null });
  expect((await planSet(store, risk.id, { blocking: false })).blocking).toBe(0);
  expect(await planReopen(store, q4.id)).toMatchObject({ status: "open", resolution: null });
  expect((await eventsForItemFor(store, q4.id)).some(e => e.payload?.includes(resolution))).toBe(true);
  const scope = await add("scope");
  expect(scope.scope_state).toBeNull();
  const req = await add("requirement", { scope: scope.key, priority: "could" });
  for (const row of [scope, req]) await planSet(store, row.id, { release: "R2" });
  expect(await read("F10")).toMatchObject({ release: "R2", scope_key: "S8" });
}
