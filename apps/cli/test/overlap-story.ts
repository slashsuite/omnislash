import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { addCapability } from "../src/capabilities.ts";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { addOverlapCheck, addOverlapMatch, decideOverlapMatch, listOverlapChecks, overlapRecord } from "../src/overlap.ts";
import { createInitiative, openRelease } from "../src/releases.ts";
import { assignProjectRole, bootstrapCeo, setCompanyRole, type StaffDirectory } from "../src/staff.ts";
import { stamps } from "./jasper-write-story.ts";
import { at, ceo, initiative, key, sponsor } from "./staff-story.ts";

export async function overlapStory(s: Store) {
  const directory: StaffDirectory = { employment: async () => "active" };
  const pm = "manager@example.test", other = "other@example.test";
  const signin = async (email: string, sub = email) => ({
    personId: await createSigninSession(s, { google_sub: sub, email, name: "PM", hd: "example.test" }, sub),
  });
  const actor = await signin(pm), by = `person:${actor.personId}`;
  await bootstrapCeo(s, directory, ceo, at);
  for (const email of [pm, other]) await setCompanyRole(s, directory, ceo, "pm", email, at);
  const second = "PRJ-30";
  for (const [id, seq] of [[key, 14], [second, 30]] as const) {
    await initiative(s, id, seq);
    await assignProjectRole(s, directory, ceo, id, "sponsor", sponsor, at);
    await assignProjectRole(s, directory, sponsor, id, "pm", pm, at);
  }
  await openRelease(s, key);
  const test = await createInitiative(s, { title: "Test", business: "Bonds", workspace: "test" });
  await openRelease(s, test.key);
  const day = "2026-12-03", change = "2027-01-07";
  const scope = { initiative: key, release: "R1" };
  const intake = { ...scope, stage: "intake", checkedOn: day, dueOn: day } as const;
  const check = (input: Parameters<typeof addOverlapCheck>[3]) => addOverlapCheck(s, directory, actor, input);
  const match = (input: Parameters<typeof addOverlapMatch>[3]) => addOverlapMatch(s, directory, actor, input);
  const decide = (input: Parameters<typeof decideOverlapMatch>[3]) => decideOverlapMatch(s, directory, actor, input);
  const record = () => overlapRecord(s, key, "R1");
  const empty = { latest: null, dueOn: null, overlapOn: null, openMatches: [] };
  expect(await record()).toEqual(empty);
  await expect(addOverlapCheck(s, directory, await signin(other), intake)).rejects.toThrow("owner");
  await expect(addOverlapCheck(s, directory, await signin(pm, "jasper-smoke"), intake)).rejects.toThrow("Smoke");
  await expect(addOverlapCheck(s, { employment: async () => "suspended" }, actor, intake)).rejects.toThrow("active staff");
  await expect(check({ ...intake, stage: "change", reason: " " })).rejects.toThrow("reason");
  await expect(check({ ...intake, checkedOn: "2026-02-29" })).rejects.toThrow("YYYY");
  await expect(check({ ...intake, dueOn: "2026-13-03" })).rejects.toThrow("YYYY");
  await expect(check({ ...intake, dueOn: "2026-12-02" })).rejects.toThrow("before");
  await expect(check({ ...intake, release: "R01" })).rejects.toThrow("release");
  const held = "1234567890";
  await expect(check({ ...intake, stage: "change", reason: held })).rejects.toThrow("held");
  expect(await record()).toEqual(empty);
  const first = await check(intake);
  expect(first.recorded_by).toBe(by);
  expect(await stamps(s, by)).toEqual(["overlap.check"]);
  expect((await record()).overlapOn).toBe(day);
  const target = "ocr";
  await addCapability(s, target, { name: "OCR", by: "PM", on: day });
  const proposal = { ...scope, checkId: first.id, kind: "capability", target, note: "Scan", recordedOn: day } as const;
  await expect(match({ ...proposal, release: "R2", note: held })).rejects.toThrow("Unknown overlap check");
  const audit = async () => ({
    holds: await s.q.select().from(s.t.heldInput).orderBy(s.t.heldInput.id),
    events: await s.q.select().from(s.t.event).orderBy(s.t.event.id),
  });
  const before = await audit();
  await expect(match({ ...proposal, kind: "project", target: test.key, note: held })).rejects.toThrow("Invalid project");
  await openRelease(s, key);
  const closing: StaffDirectory = { employment: async () => {
    const r = s.t.initiativeRelease;
    await s.q.update(r).set({ state: "closed" }).where(eq(r.id, key + "/R3"));
    return "active";
  } };
  await expect(addOverlapCheck(s, closing, actor, {
    ...intake, release: "R3", stage: "change", reason: held,
  })).rejects.toThrow("active release");
  expect(await audit()).toEqual(before);
  await expect(match({ ...proposal, note: held })).rejects.toThrow("held");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(2);
  expect(JSON.stringify(await s.q.select().from(s.t.event))).not.toContain(held);
  expect((await record()).latest?.matches).toEqual([]);
  await expect(match({ ...proposal, target: "missing" })).rejects.toThrow("capability");
  for (const invalid of [key, test.key, "PRJ-999"])
    await expect(match({ ...proposal, kind: "project", target: invalid })).rejects.toThrow("project");
  await s.q.update(s.t.initiative).set({ smoke_run_id: "run" }).where(eq(s.t.initiative.key, test.key));
  await expect(check({ ...intake, initiative: test.key })).rejects.toThrow("smoke");
  await expect(match({ ...proposal, recordedOn: "yesterday" })).rejects.toThrow("YYYY");
  await expect(match({ ...proposal, recordedOn: "2026-12-02" })).rejects.toThrow("before");
  const a = await match(proposal);
  await expect(match(proposal)).rejects.toThrow("Duplicate");
  const b = await match({ ...proposal, kind: "project", target: second });
  const decision = { ...scope, matchId: a.id, decision: "same", decidedOn: day } as const;
  await expect(decide({ ...decision, release: "R2" })).rejects.toThrow("Unknown overlap match");
  await expect(decide({ ...decision, decidedOn: "2026-11-31" })).rejects.toThrow("YYYY");
  await expect(decide({ ...decision, decidedOn: "2026-12-02" })).rejects.toThrow("before");
  await decide(decision);
  expect((await record()).overlapOn).toBeNull();
  await expect(decide({ ...decision, decision: "different" })).rejects.toThrow("final");
  const race = await Promise.allSettled([decide({ ...decision, matchId: b.id }), decide({ ...decision, matchId: b.id, decision: "different" })]);
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(String(race.find(r => r.status === "rejected")?.reason)).toContain("final");
  expect(await stamps(s, by)).toEqual(["overlap.check", "overlap.match", "overlap.match", "overlap.decide", "overlap.decide"]);
  expect((await record()).overlapOn).toBe(day);
  const next = await check({ ...intake, stage: "change", checkedOn: change, dueOn: change, reason: "Added scans" });
  await match({ ...proposal, checkId: next.id, recordedOn: change });
  expect(await record()).toMatchObject({ latest: { id: next.id }, overlapOn: day, dueOn: change });
  expect(await overlapRecord(s, key, "R2")).toEqual(empty);
  const tie = await check({ ...intake, stage: "scoping", checkedOn: change, dueOn: change });
  const older = await check({ ...intake, checkedOn: "2026-12-01" });
  const history = await listOverlapChecks(s, key, "R1");
  expect(history.map(c => c.id)).toEqual([tie.id, next.id, first.id, older.id]);
  expect(history[2]?.matches.map(m => m.decided_by)).toEqual([by, by]);
  expect(history[2]?.matches[0]?.decision).toBe("same");
  const may = { initiative: second, release: "R1", checkedOn: "2027-05-18", dueOn: "2027-05-24", stage: "scoping" } as const;
  const pending = await check(may);
  const open = await match({ ...proposal, initiative: second, checkId: pending.id, kind: "project", target: key, recordedOn: may.checkedOn });
  expect(await overlapRecord(s, second, "R1")).toMatchObject({ openMatches: [open], dueOn: may.dueOn, overlapOn: null });
  const r = s.t.initiativeRelease;
  await s.q.update(r).set({ state: "closed" }).where(eq(r.id, pending.release_id));
  await expect(check(may)).rejects.toThrow("active release");
  await expect(decide({ ...decision, initiative: second, matchId: open.id, decidedOn: may.dueOn })).rejects.toThrow("active release");
  expect((await overlapRecord(s, second, "R1")).openMatches).toEqual([open]);
}
