import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { planRead, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { packV2 } from "../src/pack-v2.ts";
import { moveRelease, setReleaseState } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { readScopingPack, saveScopingPack, type PackInput } from "../src/scoping-pack.ts";
import { assignProjectRole, setProjectSolo, appointGrant, setCompanyRole } from "../src/staff.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { linkNotice } from "./scoping-plans-story.ts";
import { ceo, key as initiative } from "./staff-story.ts";

export async function scopingPackStory(s: Store) {
  const { directory, personId, ownerId, releaseId, freeze, events, doc } = await preparePackage(s);
  const target = { initiative, release: "R1", workspace: "live" } as const;
  const base = { ...target, action: "record", expected: null, key: "C-1", text: "Notify applicants",
    reviewer: "Dispatch lead", fields: ["Address"], recipients: ["Dispatch"], staffRule: "not_applicable",
    lawfulGround: "Consent", requirement: { key: "F1", revision: 1 }, criterion: { key: "AC1", revision: 1 } } satisfies PackInput;
  const save = (data: PackInput = base, who = personId) => saveScopingPack(s, directory, who, data);
  const read = async (who = personId) => readScopingPack(s, directory, who, target, await packV2(s, target));
  const passes = async () => (await packV2(s, target)).check.pass;
  const login = (email: string) => createSigninSession(s, { email, google_sub: email, name: email, hd: "example.test" }, email);
  const manager = "manager@example.test", officer = "officer@example.test", other = "other@example.test";
  const io = await login(officer), otherId = await login(other);
  const check = (key: string, expected: string, who = io) => save({ ...target, key, expected, action: "check" }, who);
  await setCompanyRole(s, directory, ceo, "io", officer);
  await setCompanyRole(s, directory, ceo, "pm", other);
  expect(await read()).toMatchObject({ canRecord: false });
  await expect(save()).rejects.toThrow("unfrozen");
  const snapshot = await freeze();
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await expect(save()).rejects.toThrow("unfrozen");
  await refusePlan(s, { directory }, { personId: ownerId }, { releaseId, snapshotId: snapshot.id, reason: "Review evidence" });
  await setReleaseState(s, releaseId, { from: "active", to: "paused" });
  await expect(save()).rejects.toThrow("unfrozen");
  await setReleaseState(s, releaseId, { from: "paused", to: "active" });
  expect(await read()).toMatchObject({ canRecord: true, nextClaim: "C-1", nextPurpose: "P-1" });
  const before = await events();
  const missing = { ...base, requirement: { key: "F99", revision: 1 } };
  await expect(save(missing, ownerId)).rejects.toThrow("Write owner required");
  await expect(save({ ...missing, workspace: "test" })).rejects.toThrow("unfrozen");
  await expect(save(missing)).rejects.toThrow("Incomplete pack links");
  await expect(save({ ...base, initiative: "bad" })).rejects.toThrow("Invalid pack target");
  for (const who of [ownerId, otherId, io]) await expect(save(base, who)).rejects.toThrow();
  const endsAt = new Date(Date.now() + 86400000).toISOString();
  await appointGrant(s, directory, manager, { kind: "deputy", releaseId, role: "pm", decisions: ["freeze"], grantee: other, endsAt });
  await expect(save(base, otherId)).rejects.toThrow();
  expect(await read(otherId)).toBeNull();
  const p = s.t.signinPerson;
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, personId));
  await expect(save()).rejects.toThrow();
  expect(await read()).toBeNull();
  await s.q.update(p).set({ google_sub: manager }).where(eq(p.id, personId));
  await planSet(s, (await planRead(s, initiative + ":F9")).id, { expect: 1, release: "R2" });
  for (const patch of [{ workspace: "test" }, { requirement: { key: "F2", revision: 1 } },
    { requirement: { key: "F9", revision: 2 } }, { unknown: true }, { text: "x".repeat(2001) },
    { reviewer: "x".repeat(301) }, { recipients: Array(21).fill("Dispatch") }, { fields: [] },
    { criterion: { ...base.criterion, id: "spoof" } }, { text: "1234567890" }] as const)
    await expect(save({ ...base, ...patch } as PackInput)).rejects.toThrow();
  expect(await events()).toEqual(before);
  expect(await s.q.select().from(s.t.packRevision)).toHaveLength(0);
  expect(await s.q.select().from(s.t.packReview)).toHaveLength(0);
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(1);
  const results = await Promise.allSettled([save(), save()]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const first = (await packV2(s, target)).items[0]!.id;
  await expect(check("C-1", first, personId)).rejects.toThrow();
  await assignProjectRole(s, directory, ceo, initiative, "sponsor", manager);
  for (const role of ["business_owner", "process_owner", "data_owner"] as const)
    await assignProjectRole(s, directory, manager, initiative, role, manager);
  const chief = { personId: await login(ceo) };
  await setProjectSolo(s, directory, chief, initiative, manager, "Single operator");
  await appointGrant(s, directory, officer, { kind: "deputy_io", grantee: manager, endsAt });
  await expect(check("C-1", first, personId)).rejects.toThrow("independent");
  await setProjectSolo(s, directory, chief, initiative, undefined, "Independent checks");
  await setCompanyRole(s, directory, ceo, "io", manager);
  await expect(check("C-1", first, personId)).rejects.toThrow("independent");
  expect(await read()).toMatchObject({ items: [{ canCheck: false, reason: expect.stringContaining("You wrote") }] });
  await setProjectSolo(s, directory, chief, initiative, manager, "Single operator");
  expect(await read()).toMatchObject({ items: [{ canCheck: true }] });
  await check("C-1", first, personId);
  await setProjectSolo(s, directory, chief, initiative, undefined, "Team joined");
  expect(await read()).toMatchObject({ items: [{ solo: true, checked: true }] });
  expect(await passes()).toBe(false);
  const purpose = await save({ ...base, key: "P-1" });
  expect(await passes()).toBe(false);
  const deputy = "cover@example.test";
  await appointGrant(s, directory, officer, { kind: "deputy_io", grantee: deputy, endsAt });
  await check("P-1", purpose, await login(deputy));
  expect(await passes()).toBe(true);
  const revised = await save({ ...base, expected: first, text: "Notify dispatch" });
  expect(await passes()).toBe(false);
  await expect(check("C-1", first)).rejects.toThrow("Stale");
  await planSet(s, (await planRead(s, initiative + ":F1")).id, { expect: 1, title: "New requirement" });
  await expect(check("C-1", revised)).rejects.toThrow("Incomplete");
  expect(await read(io)).toMatchObject({ items: [{ complete: false }, { complete: false }] });
  for (const [key, expected] of [["C-1", revised], ["P-1", purpose]] as const)
    await check(key, await save({ ...base, key, expected, requirement: { key: "F1", revision: 2 } }));
  expect(await passes()).toBe(true);
  await s.q.update(s.t.item).set({ project_id: "intake" }).where(eq(s.t.item.id, doc));
  await linkNotice(s, releaseId, doc, 9, "notice", "C-2");
  const view = await read(io);
  if (!view?.available) throw new Error("Missing pack");
  const item = view.items.find(i => i.key === "C-2")!;
  expect(item.links).toBeNull();
  const change = { ...base, key: item.key, expected: item.expected };
  await expect(save(change)).rejects.toThrow("links to a document");
  await expect(save(change, ownerId)).rejects.toThrow("Write owner");
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, personId));
  await expect(save(change)).rejects.toThrow("unfrozen");
  await s.q.update(p).set({ google_sub: manager }).where(eq(p.id, personId));
  await check(item.key, item.expected);
  expect(await passes()).toBe(true);
  await planSet(s, (await planRead(s, initiative + ":AC1")).id, { expect: 1, title: "New test" });
  expect(await passes()).toBe(false);
}
