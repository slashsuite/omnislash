import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { jasperChecks, jasperFacts } from "../src/release-facts.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { readScopingStaffRules, saveScopingStaffRule, type StaffRuleInput } from "../src/scoping-staff-rules.ts";
import { appointGrant, setCompanyRole } from "../src/staff.ts";
import { staffStatus, writeStaffRecord } from "../src/staff-records.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { ceo, key as initiative } from "./staff-story.ts";

export async function scopingStaffStory(s: Store) {
  const { directory, personId, ownerId, releaseId, freeze } = await preparePackage(s);
  const { q, t } = s;
  const target = { initiative, release: "R1", workspace: "live" } as const;
  const login = (email: string) => createSigninSession(s, { email, google_sub: email, name: email, hd: "example.test" }, email);
  const pm = "manager@example.test";
  const officer = "officer@example.test", other = "other@example.test";
  const io = await login(officer), second = await login(other);
  await setCompanyRole(s, directory, ceo, "io", officer);
  await setCompanyRole(s, directory, ceo, "pm", other);
  const endsAt = new Date(Date.now() + 3 * 86400000).toISOString();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
  const day = (offset: number) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0,10);
  let offset = 1;
  const calendar = { now: () => new Date(Date.now() + offset * 86400000) };
  const policy = { purpose: "Compare delays", reason: "Timing", readers: "Owners", notice: "Briefing",
    access: "Desk", correction: "Review", restriction: "Pause" };
  const agreed = day(-89);
  await q.insert(t.staffRecord).values({ release_id: releaseId, rule: "SR-1", revision: 4, evidence: JSON.stringify({
    applicability: "used", approvedOn: agreed, firstUse: agreed, firstApproval: agreed, dates: { baselineAgreed: agreed },
    policy: { ...policy, ground: "s11(1)(f)", copies: [crypto.randomUUID(), crypto.randomUUID()] }, corrected: [], deleted: [],
  }) });
  const base = { ...target, rule: "SR-4", revision: 1 } as const;
  const record = { ...base, action: "record", policy } as const;
  const unused = { ...base, action: "unused" } as const;
  const approve = { ...base, action: "approve" } as const;
  const date = { ...base, action: "date", applicationEnd: day(30) } as const;
  const deletion = { ...target, rule: "SR-1", action: "delete", copy: 1, revision: 4 } as const;
  const save = (input: StaffRuleInput, who = personId) => saveScopingStaffRule(s, directory, who, input, calendar);
  const read = (who = personId) => readScopingStaffRules(s, directory, who, target, calendar);
  const status = (rule: "SR-1" | "SR-4") => staffStatus(s, releaseId, rule, calendar);
  const passes = async () => jasperChecks(jasperFacts({ popia: [], questions: [], risks: [], requirements: [], criteria: [], scope: [] }),
    { sr1: (await status("SR-1")).fact, sr4: (await status("SR-4")).fact }).find(c => c.id === "check-8")!.pass;
  const copies = async () => JSON.parse((await q.select().from(t.staffRecord).where(eq(t.staffRecord.rule, "SR-4")))[0]!.evidence).policy.copies;
  const writes = () => q.select().from(t.event).where(eq(t.event.type, "jasper.write"));
  await writeStaffRecord(s, directory, { personId }, { ...record, revision: 0,
    policy: { ...policy, ground: "s11(1)(f)", copies: [crypto.randomUUID(), crypto.randomUUID()] } });
  const snapshot = await freeze();
  const blocked = async () => {
    const before = await writes();
    for (const action of [record, unused, date, approve, deletion])
      await expect(save(action, action === approve || action === deletion ? io : personId)).rejects.toThrow();
    expect(await writes()).toEqual(before);
    expect((await status("SR-4")).revision).toBe(1);
    expect((await status("SR-1")).revision).toBe(4);
  };
  await blocked();
  const release = (stage: number, state: "active" | "paused" = "active") => q.update(t.initiativeRelease).set({ stage, state }).where(eq(t.initiativeRelease.id, releaseId));
  await release(4);
  await refusePlan(s, { directory }, { personId: ownerId }, { releaseId, snapshotId: snapshot.id, reason: "Recheck" });
  expect((await read())?.sr4.canRecord).toBe(true);
  for (const stage of [2,4]) {
    await release(stage);
    await blocked();
  }
  await release(3, "paused");
  await blocked();
  await release(3);
  for (const rule of ["SR-1","SR-4"])
    await q.insert(t.heldInput).values({ id: rule, target: "staff-record:" + releaseId + ":" + rule, kind: "text",
      state: "held", held_by: pm, held_at: new Date().toISOString(), expires_at: endsAt });
  await blocked();
  await q.delete(t.heldInput);
  offset = 0;
  const before = await writes();
  for (const who of [ownerId, second, io]) await expect(save(record, who)).rejects.toThrow();
  await appointGrant(s, directory, pm, { kind: "deputy", releaseId, role: "pm", decisions: ["freeze"], grantee: other, endsAt });
  await expect(save(record, second)).rejects.toThrow();
  expect(await read(second)).toBeNull();
  await q.update(t.signinPerson).set({ google_sub: "jasper-smoke" }).where(eq(t.signinPerson.id, personId));
  await expect(save(record)).rejects.toThrow();
  expect(await read()).toBeNull();
  await q.update(t.signinPerson).set({ google_sub: pm }).where(eq(t.signinPerson.id, personId));
  for (const bad of [{ ...record, workspace: "test" }, { ...record, unknown: true },
    { ...record, policy: { ...policy, copies: [] } }, { ...record, policy: { ...policy, notice: "x".repeat(501) } },
    { ...deletion, rule: "SR-4" }, ...[record, unused, date, approve].map(a => ({ ...a, rule: "SR-1" }))])
    await expect(save(bad as StaffRuleInput)).rejects.toThrow();
  await expect(save({ ...record, revision: 0 })).rejects.toThrow("Stale");
  for (const applicationEnd of [day(-1), today]) await expect(save({ ...date, applicationEnd })).rejects.toThrow("Invalid end date");
  await expect(save(approve, io)).rejects.toThrow();
  await expect(save(deletion)).rejects.toThrow();
  expect(await writes()).toEqual(before);
  await save(unused);
  await expect(save({ ...approve, revision: 2 })).rejects.toThrow();
  await save({ ...approve, revision: 2 }, io);
  expect(await passes()).toBe(true);
  expect((await read(io))?.sr1.canConfirmDeletion).toBe(false);
  await save({ ...record, revision: 3 });
  const ids = await copies();
  expect(ids).toHaveLength(2);
  expect((await read(io))?.sr4).toMatchObject({ canApprove: false, next: "the PM sets the application end date." });
  await save({ ...date, revision: 4 });
  await expect(save({ ...date, revision: 5 })).rejects.toThrow("Date already set");
  await appointGrant(s, directory, officer, { kind: "deputy_io", grantee: pm, endsAt });
  expect((await read())?.sr4.canApprove).toBe(false);
  await expect(save({ ...approve, revision: 5 })).rejects.toThrow();
  await save({ ...approve, revision: 5 }, io);
  await save({ ...record, revision: 6, policy: { ...policy, purpose: "Revised" } });
  expect(await copies()).toEqual(ids);
  expect((await read())?.sr4).toMatchObject({ approvedOn: undefined, endsOn: date.applicationEnd });
  await save({ ...approve, revision: 7 }, io);
  expect(await passes()).toBe(true);
  offset = 1;
  expect(await passes()).toBe(false);
  await save(deletion, io);
  expect(await passes()).toBe(false);
  await save({ ...deletion, revision: 5, copy: 2 }, io);
  expect(await passes()).toBe(true);
}
