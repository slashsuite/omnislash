import { searchItemIds } from "../src/search.ts";
import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { planAdd, planList, planRead, planReopen, planResolve, planSet } from "../src/commands/plan.ts";
import { openItemsFor } from "../src/commands/status.ts";
import { eventsForItemFor } from "../src/events.ts";
import { appendNote, createItem, deleteItem, editItem, queryItems } from "../src/items.ts";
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
  const closed = await planResolve(store, q4.id, { expect: q4.revision, resolution });
  expect(closed.revision).toBe(2);
  expect(await read("Q4")).toMatchObject({ status: "closed", resolution });
  expect((await list("question")).map(r => r.key)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q5"]);
  expect(await read("Q5")).toMatchObject({ blocking: 0, owner: "PM", due: "2027-02-20", test_key: "AC12" });
  expect((await list("scope")).map(r => r.scope_state)).toEqual(["in", "in", "in", "in", "in", "out", "out"]);
  expect((await list("requirement")).map(r => r.priority)).toEqual(["must", "must", "must", "must", "should", "should", "could", "could", "could"]);
  expect((await list("criterion")).map(r => r.covers)).toEqual(targets);
  expect(await read("F5")).toMatchObject({ step: 2, scope_key: "S5" });
  const risk = await add("risk");
  const action = await add("action");
  expect(action.key).toBe("A1");
  expect((await read("AC1")).kind).toBe("criterion");
  await expect(add("action", { blocking: true })).rejects.toThrow("blocking");
  for (const row of [q5, risk]) await expect(planResolve(store, row.id, { expect: 1 })).rejects.toThrow("resolution");
  await expect(planResolve(store, action.id, { expect: 1, resolution: "" })).rejects.toThrow("resolution");
  expect(await planResolve(store, action.id, { expect: 1 })).toMatchObject({ status: "closed", resolution: null });
  expect(await planReopen(store, action.id, { expect: 2 })).toMatchObject({ status: "open" });
  expect(await planResolve(store, action.id, { expect: 3, resolution: "Sent" })).toMatchObject({ resolution: "Sent" });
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
  for (const fields of [{ projectId: "second" }, { title: "new" }, { body: "new" }, { priority: 1 }]) {
    await expect(editItem(store, q5.id, fields)).rejects.toThrow("ob plan set");
  }
  await expect(appendNote(store, q5.id, "note")).rejects.toThrow("ob log comment");
  expect(q5.revision).toBe(1);
  for (const expectRevision of [0, 1.5, [1]]) {
    await expect(planSet(store, q5.id, { expect: expectRevision, title: "new" })).rejects.toThrow("--expect");
  }
  const initial = { expect: q5.revision };
  await expect(planResolve(store, q5.id, { ...initial, resolution: "" })).rejects.toThrow("resolution");
  const f1 = await read("F1");
  const ac1 = await read("AC1");
  await expect(planResolve(store, f1.id, { expect: f1.revision, resolution: "done" })).rejects.toThrow("questions");
  await expect(planSet(store, ac1.id, { expect: ac1.revision, clear: ["covers"] })).rejects.toThrow("covers");
  for (const field of ["key", "initiative", "kind"]) await expect(planSet(store, q5.id, { ...initial, [field]: "x" })).rejects.toThrow(field);
  await expect(planSet(store, q5.id, initial)).rejects.toThrow("needs a field");
  expect(await read("Q5")).toEqual(q5);
  const edited = await planSet(store, q5.id, { ...initial, title: "Intakeverification", clear: ["owner", "due", "test"] });
  expect(edited).toMatchObject({ revision: 2, owner: null, due: null, test_key: null });
  expect(await searchItemIds(store, "Intakeverification")).toContain(q5.id);
  for (const write of [planSet, planResolve, planReopen]) {
    await expect(write(store, q5.id, {})).rejects.toThrow("requires --expect");
    await expect(write(store, q5.id, initial)).rejects.toThrow("changed since you read it");
    expect(await read("Q5")).toEqual(edited);
  }
  await expect(planResolve(store, q4.id, { expect: q4.revision, resolution })).rejects.toThrow("changed since you read it");
  await expect(planResolve(store, q4.id, { expect: closed.revision, resolution })).rejects.toThrow("already closed");
  expect(await read("Q4")).toEqual(closed);
  expect((await planSet(store, risk.id, { expect: risk.revision, blocking: false })).blocking).toBe(0);
  expect(await planReopen(store, q4.id, { expect: closed.revision })).toMatchObject({ revision: 3, status: "open", resolution: null });
  expect((await eventsForItemFor(store, q4.id)).some(e => e.payload?.includes(resolution))).toBe(true);
  const scope = await add("scope");
  expect(scope.scope_state).toBeNull();
  const req = await add("requirement", { scope: scope.key, priority: "could" });
  for (const row of [scope, req]) await planSet(store, row.id, { expect: row.revision, release: "R2" });
  await expect(add("scope", { scope_state: "confirmed" })).rejects.toThrow("scope status");
  for (const scope_state of ["in", "out"])
    await expect(add("requirement", { priority: "must", scope_state })).rejects.toThrow("requirement status");
  await expect(add("question", { scope_state: "proposed" })).rejects.toThrow("cannot set --scope_state");
  for (const [row, states] of [[scope, ["proposed", "in", "out"]], [req, ["proposed", "to_confirm", "confirmed"]]] as const) {
    for (const state of [...states, null]) {
      const expectRevision = (await read(row.key)).revision;
      await planSet(store, row.id, { expect: expectRevision, ...(state ? { scope_state: state } : { clear: ["scope_state"] }) });
      expect((await read(row.key)).scope_state).toBe(state);
    }
  }
  expect((await eventsForItemFor(store, req.id)).some(e => e.type === "scope.changed")).toBe(false);
  expect(await read("F10")).toMatchObject({ release: "R2", scope_key: "S8" });
}
