import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { planRead, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { docSet } from "../src/commands/doc.ts";
import { createItem, getItem } from "../src/items.ts";
import { showSnapshot } from "../src/package-snapshot.ts";
import { moveRelease } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { packV2, writePackV2, type PackRecord } from "../src/pack-v2.ts";
import { setCompanyRole } from "../src/staff.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { at, ceo } from "./staff-story.ts";

export async function packStory(s: Store, observe?: (check: Awaited<ReturnType<typeof packV2>>["check"]) => Promise<void>) {
  const { personId, ownerId, directory, doc, events, freeze, releaseId } = await preparePackage(s);
  const target = { initiative: "PRJ-14", release: "R1", workspace: "live" } as const;
  const read = async () => {
    const pack = await packV2(s, target);
    await observe?.(pack.check);
    return pack;
  };
  const email = "officer@example.test";
  const io = await createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  await setCompanyRole(s, directory, ceo, "io", email, at);
  const requirement = await planRead(s, target.initiative + ":F1");
  const criterion = await planRead(s, target.initiative + ":AC1");
  const link = ({ id, key, revision }: typeof requirement) => ({ id, key, revision });
  const base: PackRecord = {
    text: "Notify applicants", lawfulGround: "Consent", fields: ["Address"], recipients: ["Dispatch"],
    reviewer: "Dispatch lead", staffRule: "not_applicable",
    evidence: { kind: "plan", requirement: link(requirement), criterion: link(criterion) },
  };
  const document: PackRecord = { ...base, evidence: {
    kind: "document", designated: true, document: doc, version: 9,
    condition: { key: "notice", step: 1, document: doc, version: 9, check: "exists_before_real_access" },
  } };
  const save = (key: string, record = base, expected: string | null = null, who = personId) =>
    writePackV2(s, directory, who, { ...target, key, record, expected, action: "record" });
  const check = (key: string, expected: string, who = io) =>
    writePackV2(s, directory, who, { ...target, key, expected, action: "check" });
  expect((await read()).check.gaps).toHaveLength(2);
  await expect(save("C-1")).rejects.toThrow("unfrozen");
  const original = await showSnapshot(s, (await freeze()).id);
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await refusePlan(s, { directory }, { personId: ownerId }, {
    releaseId, snapshotId: original.id, reason: "Revise evidence",
  });
  const draft = { ...target, key: "C-1", action: "record", expected: null, record: base } as const;
  await expect(writePackV2(s, directory, personId, { ...draft, workspace: "test" })).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: "synthetic" });
  await expect(save("C-1")).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: null });
  for (const text of ["1234567890", "Plan"]) {
    let calls = 0;
    await expect(writePackV2(s, { async employment() {
      if (++calls === 1) await s.q.update(s.t.initiativeRelease).set({ stage: 4 });
      return "active";
    } }, personId, { ...draft, record: { ...base, text } })).rejects.toThrow("Scoping");
    await s.q.update(s.t.initiativeRelease).set({ stage: 3 });
  }
  await expect(save("C-1", base, null, ownerId)).rejects.toThrow();
  await expect(save("C-1", document)).rejects.toThrow();
  await s.q.update(s.t.item).set({ project_id: "intake" }).where(eq(s.t.item.id, doc));
  await expect(save("C-1", { ...base, reviewer: " " })).rejects.toThrow();
  await expect(save("C-1", { ...base, text: "1234567890" })).rejects.toThrow("held");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(1);
  expect(await events()).toHaveLength(2);
  const keys = [...Array.from({ length: 8 }, (_, i) => "C-" + (i + 1)), "P-1", "P-2"];
  const ids = new Map<string, string>();
  for (const key of keys) {
    const record = ["C-5", "C-6", "C-8"].includes(key) ? document : base;
    ids.set(key, await save(key, { ...record, text: record.text + " " + key }));
    if (key === "C-1") expect((await read()).check.gaps).toContain("Pack needs purposes");
  }
  const first = ids.get("C-1")!;
  await expect(check("C-1", first, personId)).rejects.toThrow();
  await expect(check("C-2", first)).rejects.toThrow();
  await expect(check("C-9", first)).rejects.toThrow();
  expect((await read()).check.gaps).toHaveLength(10);
  for (const [key, id] of ids) await check(key, id);
  await expect(check("C-1", first)).rejects.toThrow();
  const done = await read();
  expect(done.check.pass).toBe(true);
  expect(done.facts.conditions).toEqual([{ key: "notice", step: 1 }]);
  expect(JSON.stringify(done.check)).not.toContain("Dispatch");
  expect((await packV2(s, { ...target, release: "R2" })).check.pass).toBe(false);
  const results = await Promise.allSettled(["Lead", "Manager"].map(reviewer =>
    save("C-1", { ...base, reviewer }, first)));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(check("C-1", first)).rejects.toThrow();
  const changed = await read();
  expect(changed.check.gaps).toEqual(["C-1 needs IO review"]);
  await check("C-1", changed.items.find(i => i.key === "C-1")!.id);
  expect((await read()).check.pass).toBe(true);
  // A temporarily inaccessible document can return with its old condition intact.
  const other = await createItem(s, { type: "reference", title: "Other notice", projectId: "intake" });
  const move = (project_id: string | null) => s.q.update(s.t.item).set({ project_id }).where(eq(s.t.item.id, doc));
  await move(null);
  const replacement = await save("P-1", { ...base, evidence: {
    kind: "document", designated: true, document: other, version: 1,
    condition: { key: "notice", step: 2, document: other, version: 1, check: "exists_before_real_access" },
  } }, ids.get("P-1")!);
  await check("P-1", replacement);
  await move("intake");
  const conflict = await read();
  expect(conflict.check.pass).toBe(false);
  expect(conflict.facts.conditions).toEqual([]);
  expect(conflict.facts.claims.filter(c => !c.linksComplete)).toHaveLength(3);
  expect(conflict.facts.purposes.find(p => p.key === "P-1")?.linksComplete).toBe(false);
  await check("P-1", await save("P-1", base, replacement));
  expect((await read()).check.pass).toBe(true);
  await docSet(s, (await getItem(s, doc))!, { body: "Updated notice", expect_version: 9 });
  expect((await read()).facts.claims.filter(c => !c.linksComplete)).toHaveLength(3);
  if (document.evidence.kind !== "document") throw new Error("Expected document");
  const e = document.evidence;
  for (const key of ["C-5", "C-6", "C-8"]) {
    const id = await save(key, { ...document, evidence: { ...e, version: 10, condition: { ...e.condition, version: 10 } } }, ids.get(key)!);
    await check(key, id);
  }
  expect((await read()).check.pass).toBe(true);
  expect((await freeze({ docVersion: 10 })).n).toBe(original.n + 1);
  await expect(save("C-9")).rejects.toThrow("unfrozen");
  expect(await showSnapshot(s, original.id)).toEqual(original);
  await planSet(s, criterion.id, { expect: 1, title: "Changed test" });
  expect((await read()).facts.purposes.every(p => !p.ioChecked)).toBe(true);
  expect(await s.q.select().from(s.t.packReview)).toHaveLength(16);
  expect(await events()).toHaveLength(35);
}
