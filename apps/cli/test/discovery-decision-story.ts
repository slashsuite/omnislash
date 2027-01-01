import { expect } from "bun:test";
import { and, eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { discoveryHistory, saveDiscovery } from "../src/discovery-decision.ts";
import type { Answer } from "../src/discovery-evidence.ts";
import { purgeHold } from "../src/held-input.ts";
import { reviewIntake } from "../src/intake-review.ts";
import { createItem } from "../src/items.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { POPIA, checklist, markDiscovery, openChecklist, popiaAllows, recordItem, reopenItems, signItem } from "../src/popia.ts";
import { createRequest, intakeView, saveRequest } from "../src/release-intake.ts";
import { testId } from "./held-input-story.ts";

export const fictional = {
  use: "Fictional labels", recipients: "Team", tools: "Paper", additional: "none",
  externalIdentifiers: "none", routine: "none",
} as const;

export async function discoveryStory(s: Store) {
  const { q, t } = s;
  const directory = { employment: async () => "active" as const };
  const login = async (name: string, sub = name) => ({ personId: await createSigninSession(s, {
    google_sub: sub, email: name + "@example.test", name, hd: "example.test",
  }, sub) });
  const pm = await login("manager"), io = await login("officer"), sponsor = await login("lead");
  const smoke = await login("manager", "jasper-smoke");
  const fields = { title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
    whoToday: "Packers", success: "Faster", safeExample: "Box" };
  const { key, releaseId } = await createRequest(s, directory, sponsor, fields);
  const target = { initiative: key, release: "R1", workspace: "live" } as const;
  const at = new Date().toISOString();
  for (const [role, email] of [["pm", "manager"], ["io", "officer"]] as const)
    await q.insert(t.staffRole).values({ role, email: email + "@example.test", set_by: "CEO", set_at: at });
  for (const [role, email] of [["pm", "manager"], ["sponsor", "lead"]] as const)
    await q.insert(t.projectRole).values({ initiative_key: key, role, email: email + "@example.test", assigned_by: "CEO", assigned_at: at });
  const history = (who = pm) => discoveryHistory(s, directory, who, target);
  const prepare = async (decision: Answer) => {
    const { revision, version, expected } = await history();
    return { ...target, revision, version, expected, decision };
  };
  const save = async (decision: Answer) => saveDiscovery(s, directory, pm, await prepare(decision));
  const check = async (allowed: boolean) => {
    const view = await intakeView(s, directory, sponsor.personId, key, target.release);
    if (view.kind !== "ok") throw new Error(view.kind);
    expect(view.checks.find(c => c.id === "discovery")?.pass).toBe(allowed);
    expect((await popiaAllows(s, target, "discovery")).allowed).toBe(allowed);
    expect(JSON.stringify(view)).not.toContain("Fictional labels");
  };
  const no = { answer: "no", reason: "Only dummy parcels", scope: fictional } as const;
  const ids = Object.keys(POPIA);
  const first = ids[0]!, second = ids[1]!;
  const yes = { answer: "yes", scope: { ...fictional, use: "Parcel study", additional: "yes" },
    information: "Names", purpose: "Check spelling", selected: [first, second] } satisfies Answer;
  const manager = { email: "manager@example.test", roles: ["pm" as const], session: true };
  const officer = { email: "officer@example.test", roles: ["io" as const], session: true };
  const revision = async (id: string) => (await checklist(s, target)).get(id)!.revision;
  const reopen = async (id: string) => reopenItems(s, target, { [id]: await revision(id) }, "Review new use", manager);
  const record = async (id: string) => recordItem(s, target, id, { applicable: false, reason: "Exempt" }, manager, await revision(id));
  const sign = async (id: string, reviewer = officer, decision: "not_applicable" | "adverse" = "not_applicable") =>
    signItem(s, target, id, { decision }, reviewer, await revision(id));
  const review = async (id: string) => { await reopen(id); await record(id); await sign(id); };
  await check(false);
  expect((await history()).history).toEqual([]);
  const initial = await prepare(no);
  await expect(history(sponsor)).rejects.toThrow("assignment");
  await expect(history(smoke)).rejects.toThrow("session");
  await expect(discoveryHistory(s, directory, io, { ...target, workspace: "test" })).rejects.toThrow("release");
  await expect(saveDiscovery(s, directory, io, initial)).rejects.toThrow("owner");
  await expect(saveDiscovery(s, directory, smoke, initial)).rejects.toThrow("session");
  await expect(saveDiscovery(s, directory, pm, { ...initial, workspace: "test" })).rejects.toThrow("release");
  await expect(saveDiscovery(s, { employment: async () => "suspended" }, pm, initial)).rejects.toThrow("active staff");
  for (const decision of [
    { ...no, reason: "\u0085" }, { ...no, scope: { ...fictional, routine: "documented" } },
    { ...no, scope: { ...fictional, externalIdentifiers: "yes" } }, { ...no, scope: { ...fictional, additional: "unknown" } },
    { ...no, scope: { ...fictional, routine: "uncovered" } }, { ...no, answer: "unsure", reason: "Who? Why?" },
    { ...no, answer: "unsure", reason: "\u0085?" },
    { ...yes, information: "" }, { ...yes, purpose: " " }, { ...yes, selected: [] },
    { ...yes, selected: [first, first] }, { ...yes, selected: ["other"] },
    { ...yes, selected: Object.assign([first], { other: second }) },
  ] satisfies Answer[]) await expect(save(decision)).rejects.toThrow("Invalid discovery");
  const racing: Store = { ...s, async txn(name, body) {
    if (name === "discovery.record") await q.update(t.staffRole).set({ ended_at: at }).where(eq(t.staffRole.role, "pm"));
    return s.txn(name, body);
  } };
  await expect(saveDiscovery(racing, directory, pm, initial)).rejects.toThrow("assignment");
  await q.update(t.staffRole).set({ ended_at: null });
  await q.update(t.initiative).set({ smoke_run_id: "smoke" });
  await expect(saveDiscovery(s, directory, pm, initial)).rejects.toThrow("release");
  await q.update(t.initiative).set({ smoke_run_id: null });
  for (const stage of [3, 4]) {
    await q.update(t.initiativeRelease).set({ stage });
    await expect(saveDiscovery(s, directory, pm, initial)).rejects.toThrow("Active");
  }
  await q.update(t.initiativeRelease).set({ stage: 1 });
  await expect(save({ ...no, scope: { ...fictional, routine: "documented", basis: testId() } })).rejects.toThrow("ID number");
  await expect(save({ ...yes, purpose: "1234567890" })).rejects.toThrow("held");
  await expect(save(no)).rejects.toThrow("hold");
  const [hold] = await q.select().from(t.heldInput);
  await purgeHold(s, hold!.id, { by: "Officer", session: true, roles: ["io"] });
  await openChecklist(s, target, manager);
  const unmarked = ids.at(-1)!;
  await recordItem(s, target, unmarked, { applicable: false, reason: "\u0085" }, manager, 1);
  await record(unmarked);
  await markDiscovery(s, target, [first], manager);
  const evidence = await createItem(s, { type: "reference", title: "Existing controls" });
  for (const id of ids.slice(0, 9)) {
    await recordItem(s, target, id, { applicable: true, evidence: [evidence] }, manager, await revision(id));
    await signItem(s, target, id, { decision: "cleared" }, officer, await revision(id));
  }
  await check(true);
  expect((await history()).history).toEqual([]);
  await expect(saveDiscovery(s, directory, pm, initial)).rejects.toThrow("Stale");
  const before = await checklist(s, target);
  const input = await prepare(no);
  const race = await Promise.allSettled([saveDiscovery(s, directory, pm, input), saveDiscovery(s, directory, pm, input)]);
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(saveDiscovery(s, directory, pm, input)).rejects.toThrow("Stale");
  expect((await history(io)).history).toEqual([expect.objectContaining({
    version: 1, request_revision: 1, person_id: pm.personId, recorded_at: expect.any(String), reason: no.reason,
    answer: "no", scope: expect.stringContaining(fictional.use),
  })]);
  const events = (await q.select().from(t.event)).filter(e => e.payload?.includes("discovery.record"));
  expect(events).toHaveLength(1);
  expect(events[0]!.payload).not.toMatch(/dummy|Fictional|answer|reason|purpose/);
  expect(await checklist(s, target)).toEqual(before);
  await check(true);
  expect((await popiaAllows(s, target, "real")).allowed).toBe(false);
  await save({ answer: "unsure", reason: "Who receives the labels?", scope: { ...fictional, additional: "unknown" } });
  await check(false);
  const intake = { ...target, revision: 1 };
  await reviewIntake(s, directory, sponsor, { ...intake, action: { type: "send_back", reason: "Clarify" } });
  await expect(save(no)).rejects.toThrow("Active");
  await saveRequest(s, directory, sponsor, { ...intake, fields: { ...fields, volume: "Weekly" } });
  await check(false);
  await save(yes);
  await check(false);
  await reopen(first);
  await recordItem(s, target, first, { applicable: true, evidence: [evidence] }, manager, await revision(first));
  await signItem(s, target, first, { decision: "cleared" }, officer, await revision(first));
  await check(false);
  await reopen(second);
  await recordItem(s, target, second, { applicable: false, reason: "\u0085" }, manager, await revision(second));
  await sign(second);
  await check(false);
  await review(second);
  await check(true);
  await check(true);
  await q.delete(t.item).where(eq(t.item.id, evidence));
  await check(false);
  await review(first);
  await check(true);
  await save({ ...yes, purpose: "Compare routes" });
  await check(false);
  await review(second);
  await reopen(first);
  await record(first);
  await sign(first, { ...officer, email: manager.email });
  await check(false);
  await reopen(first);
  await record(first);
  await sign(first, officer, "adverse");
  await check(false);
  await review(first);
  await check(true);
  await reopen(first);
  await check(false);
  await sign(first);
  await check(false);
  await review(first);
  await check(true);
  const h = t.popiaHistory;
  const signaturesForFirst = await q.select().from(h).where(and(eq(h.pop_id, first), eq(h.action, "sign")));
  const originalSign = signaturesForFirst.find(e => JSON.parse(e.payload).revision === 4)!;
  const contradictory = JSON.stringify({ ...JSON.parse(originalSign.payload), decision: "not_applicable" });
  await q.update(h).set({ payload: contradictory }).where(eq(h.payload, originalSign.payload));
  await check(false);
  await q.update(h).set({ payload: originalSign.payload }).where(eq(h.payload, contradictory));
  await check(true);
  const mark = and(eq(h.initiative, key), eq(h.release, target.release), eq(h.pop_id, first), eq(h.action, "mark"));
  const [original] = await q.select().from(h).where(mark);
  await q.update(h).set({ payload: '{"revision":99,' + original!.payload.slice(1) }).where(mark);
  await check(false);
  await q.update(h).set({ payload: original!.payload }).where(mark);
  await check(true);
  const [entry] = await q.select().from(h).where(and(eq(h.pop_id, second), eq(h.action, "sign")));
  await q.insert(h).values(entry!);
  await check(false);
  await q.delete(h).where(and(eq(h.pop_id, second), eq(h.payload, entry!.payload)));
  await q.insert(h).values(entry!);
  await check(true);
  await markDiscovery(s, target, [first], manager);
  await check(true);
  const other = await createRequest(s, directory, sponsor, fields);
  const unrelated = { initiative: other.key, release: "R1" };
  await q.insert(t.projectRole).values({ initiative_key: other.key, role: "pm", email: manager.email, assigned_by: "CEO", assigned_at: at });
  const otherTarget = { ...target, initiative: other.key };
  const { version, revision: otherRevision, expected } = await discoveryHistory(s, directory, pm, otherTarget);
  await saveDiscovery(s, directory, pm, { ...otherTarget, version, revision: otherRevision, expected, decision: no });
  expect((await popiaAllows(s, unrelated, "discovery")).allowed).toBe(true);
  await openChecklist(s, unrelated, manager);
  expect((await popiaAllows(s, unrelated, "discovery")).allowed).toBe(true);
  await markDiscovery(s, unrelated, [first], manager);
  await check(true);
  await markDiscovery(s, target, [first, ids.at(-1)!], manager);
  await check(false);
  await markDiscovery(s, target, [first], manager);
  await check(false);
  await save(no);
  await check(true);
  const stale = await prepare(yes);
  const item = await createItem(s, { type: "reference", title: "Scope" });
  await q.insert(t.planningDetail).values({ initiative: key, release: "R1", item_id: item, kind: "scope", key: "parcel" });
  await check(false);
  await expect(saveDiscovery(s, directory, pm, stale)).rejects.toThrow("Stale");
  await save(no);
  await check(true);
  await q.update(t.releaseIntake).set({ revision: 3 }).where(eq(t.releaseIntake.release_id, releaseId));
  await check(false);
  const request = { ...target, revision: 3 };
  await reviewIntake(s, directory, sponsor, { ...request, action: { type: "budget", value: "Two days" } });
  await reviewIntake(s, directory, pm, { ...request, action: { type: "check", checkedOn: "2026-12-01", dueOn: "2026-12-15" } });
  const start = () => reviewIntake(s, directory, sponsor, { ...request, action: { type: "start_discovery" } });
  await expect(start()).rejects.toThrow("POPIA");
  await save(no);
  await start();
  const signatures = await q.select().from(t.intakeDecision).orderBy(t.intakeDecision.revision);
  await save({ ...no, answer: "withdrawn", reason: "Changed use" });
  await check(false);
  expect(await q.select().from(t.intakeDecision).orderBy(t.intakeDecision.revision)).toEqual(signatures);
  expect((await q.select().from(t.initiativeRelease).where(eq(t.initiativeRelease.id, releaseId)))[0]?.stage).toBe(2);
  expect((await checklist(s, unrelated)).get(first)?.revision).toBe(2);
  const pending = await prepare(no);
  await q.insert(t.packageSnapshot).values({ id: "snapshot", release_id: releaseId, n: 1, doc_item_id: item,
    doc_version: 1, frozen_by: manager.email, person_id: pm.personId, frozen_at: at });
  await expect(saveDiscovery(s, directory, pm, pending)).rejects.toThrow("frozen");
  expect((await history()).version).toBe(pending.version);
}
