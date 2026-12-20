import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createInitiative, moveRelease, openRelease, releaseRegister, setReleaseState, showingLine } from "../src/releases.ts";

const story = [
  [1, "Jasper", 1], [6, "Sales", 7], [9, "Rentals", 6, 3], [11, "Payroll", 5],
  [12, "Insurance", 5], [14, "Bonds", 7, 2], [16, "Bonds", 3], [17, "Sales", 6],
  [18, "Finance", 4], [19, "Insurance", 2], [21, "Shared", 7], [22, "Finance", 3], [30, "Sales", 1],
] as const;

export async function seedRegister(s: Store) {
  for (const [n, business, ...stages] of story) {
    const key = `PRJ-${n}`;
    await createInitiative(s, { key, title: `Initiative ${n}`, business });
    for (const stage of stages) await openRelease(s, key, { stage, at: n === 30 ? "2026-05-01" : "2026-05-10" });
  }
  await moveRelease(s, "PRJ-14/R2", { fromStage: 2, toStage: 3, at: "2026-05-20" });
  await setReleaseState(s, "PRJ-6/R1", { from: "active", to: "closed" });
}

export async function checkRegister(s: Store) {
  await seedRegister(s);
  const { rows, counts, total } = await releaseRegister(s);
  expect(total).toBe(15);
  expect(counts).toEqual({
    initiatives: 13, byState: { active: 14, paused: 0, closed: 1 },
    byStage: { 1: 2, 2: 1, 3: 4, 4: 1, 5: 2, 6: 2, 7: 2 },
    businesses: { count: 8, names: ["Bonds", "Finance", "Insurance", "Jasper", "Payroll", "Rentals", "Sales", "Shared"] },
  });
  expect(rows.map((r) => `${r.stage} ${r.id}`)).toEqual([
    "1 PRJ-30/R1", "1 PRJ-1/R1", "2 PRJ-19/R1", "3 PRJ-9/R2", "3 PRJ-16/R1", "3 PRJ-22/R1",
    "3 PRJ-14/R2", "4 PRJ-18/R1", "5 PRJ-11/R1", "5 PRJ-12/R1", "6 PRJ-9/R1", "6 PRJ-17/R1",
    "7 PRJ-14/R1", "7 PRJ-21/R1", "7 PRJ-6/R1",
  ]);
  expect(showingLine(rows.length, total)).toBe("");
  const limited = await releaseRegister(s, { limit: 6 });
  expect(limited).toEqual({ rows: rows.slice(0, 6), total, counts });
  expect(showingLine(limited.rows.length, limited.total)).toBe("showing 6 of 15");
  const active = await releaseRegister(s, { state: "active" });
  expect(active.rows).toHaveLength(14);
  expect(active.counts.byStage).toEqual(counts.byStage);
  const id = "PRJ-14/R2";
  const read = async (key: string) => (await releaseRegister(s)).rows.find((r) => r.id === key);
  expect(await read("PRJ-14/R1")).toMatchObject({ stage: 7, stage_entered_at: "2026-05-10" });
  const original = await read(id);
  expect(original).toMatchObject({ stage: 3, stage_entered_at: "2026-05-20" });
  for (const [fromStage, toStage] of [[2, 4], [3, 3], [3, 8]] as const) {
    await expect(moveRelease(s, id, { fromStage, toStage })).rejects.toThrow(id);
  }
  await expect(setReleaseState(s, id, { from: "active", to: "closed" })).rejects.toThrow("reason");
  await expect(setReleaseState(s, id, { from: "paused", to: "active" })).rejects.toThrow(id);
  expect(await read(id)).toEqual(original);
  await setReleaseState(s, id, { from: "active", to: "paused" });
  expect((await releaseRegister(s, { stage: 3 })).counts.byStage[3]).toBe(3);
  await expect(moveRelease(s, id, { fromStage: 3, toStage: 4 })).rejects.toThrow(id);
  await setReleaseState(s, id, { from: "paused", to: "active" });
  expect(await read(id)).toEqual(original);
  await moveRelease(s, id, { fromStage: 3, toStage: 1 });
  await setReleaseState(s, id, { from: "active", to: "paused" });
  await setReleaseState(s, id, { from: "paused", to: "closed", reason: "cancelled", at: "2026-05-21" });
  expect(await read(id)).toMatchObject({ closed_at: "2026-05-21", close_reason: "cancelled" });
  expect((await releaseRegister(s)).rows.at(-2)?.id).toBe(id);
  await expect(moveRelease(s, id, { fromStage: 1, toStage: 4 })).rejects.toThrow(id);
  for (const to of ["active", "paused"] as const) await expect(setReleaseState(s, id, { from: "closed", to })).rejects.toThrow(id);
  const input = { title: "Next", business: "Bonds" };
  await expect(createInitiative(s, { ...input, key: "PRJ-14" })).rejects.toThrow("PRJ-14");
  await expect(openRelease(s, "PRJ-99")).rejects.toThrow("PRJ-99");
  expect((await openRelease(s, "PRJ-14")).id).toBe("PRJ-14/R3");
  expect((await createInitiative(s, input)).key).toBe("PRJ-31");
  const releases = await Promise.all([openRelease(s, "PRJ-14"), openRelease(s, "PRJ-14")]);
  expect(releases.map((r) => r.id).sort()).toEqual(["PRJ-14/R4", "PRJ-14/R5"]);
  const initiatives = await Promise.all([createInitiative(s, input), createInitiative(s, input)]);
  expect(initiatives.map((i) => i.key).sort()).toEqual(["PRJ-32", "PRJ-33"]);
}

export async function checkWorkspaces(s: Store) {
  const live = { title: "Transfers", business: "Bonds" };
  const demo = { title: "Practice", business: "Training", workspace: "test" } as const;
  expect(await createInitiative(s, live)).toMatchObject({ key: "PRJ-1", workspace: "live" });
  await openRelease(s, "PRJ-1");
  const before = await releaseRegister(s);
  expect(before.rows).toMatchObject([{ id: "PRJ-1/R1", workspace: "live" }]);

  expect((await createInitiative(s, demo)).key).toBe("TEST-1");
  expect((await createInitiative(s, live)).key).toBe("PRJ-2");
  expect((await createInitiative(s, demo)).key).toBe("TEST-2");
  const pair = await Promise.all([createInitiative(s, demo), createInitiative(s, demo)]);
  expect(pair.map((i) => i.key).sort()).toEqual(["TEST-3", "TEST-4"]);
  const mixed = await Promise.all([createInitiative(s, live), createInitiative(s, demo)]);
  expect(mixed.map((i) => i.key)).toEqual(["PRJ-3", "TEST-5"]);

  const explicit = { ...demo, key: "TEST-9" };
  expect(await createInitiative(s, explicit)).toMatchObject({ key: "TEST-9", seq: 9 });
  await expect(createInitiative(s, { ...live, key: "TEST-9" })).rejects.toThrow("invalid initiative key TEST-9");
  await expect(createInitiative(s, { ...demo, key: "PRJ-9" })).rejects.toThrow("invalid initiative key PRJ-9");
  await expect(createInitiative(s, explicit)).rejects.toThrow("sequence already belongs to TEST-9");
  await expect(createInitiative(s, { ...demo, key: "TEST-01" })).rejects.toThrow("sequence already belongs to TEST-1");
  // @ts-expect-error Exercise runtime validation for untyped callers.
  await expect(createInitiative(s, { ...live, workspace: "staging" })).rejects.toThrow("invalid workspace staging");

  await openRelease(s, "TEST-1");
  await openRelease(s, "TEST-2", { stage: 3 });
  await openRelease(s, "TEST-3", { stage: 5 });
  expect(await releaseRegister(s)).toEqual(before);
  const test = await releaseRegister(s, { workspace: "test" });
  expect(test.rows.map((r) => [r.id, r.workspace])).toEqual([
    ["TEST-1/R1", "test"], ["TEST-2/R1", "test"], ["TEST-3/R1", "test"],
  ]);
  expect((await openRelease(s, "TEST-1")).id).toBe("TEST-1/R2");
}
