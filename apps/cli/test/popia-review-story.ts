import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest, saveRequest } from "../src/release-intake.ts";
import { reviewIntake, type ReviewAction } from "../src/intake-review.ts";
import { popiaCheck6 } from "../src/popia.ts";
import { popiaView, reviewPopia, type PopiaAction } from "../src/popia-review.ts";
import { testId } from "./held-input-story.ts";

export function sortPracticeRows<Row extends Record<string, string | number | null>>(rows: readonly Row[]): Row[] {
  return rows
    .map(row => ({ row, key: JSON.stringify(row, Object.keys(row).sort()) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    .map(({ row }) => row);
}

export async function popiaReviewStory(s: Store) {
  const { q, t } = s;
  const directory = { employment: async () => "active" as const };
  const login = async (name: string, subject = name) => ({ personId: await createSigninSession(s, {
    google_sub: subject, email: name + "@example.test", name, hd: "example.test",
  }, subject) });
  const sponsor = await login("lead"), pm = await login("manager"), requester = await login("staff");
  const io = await login("officer"), other = await login("other"), deputy = await login("cover");
  const fields = { title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
    whoToday: "Packers", success: "Faster", safeExample: "Box" };
  const { key, releaseId } = await createRequest(s, directory, requester, fields);
  const practice = await createRequest(s, directory, requester, { ...fields, workspace: "test" });
  const scope = { initiative: key, release: "R1", workspace: "live", revision: 1 } as const;
  const demo = { ...scope, initiative: practice.key, workspace: "test" } as const;
  const at = new Date().toISOString();
  for (const [role, email] of [["pm", "manager"], ["pm", "other"], ["io", "officer"]] as const)
    await q.insert(t.staffRole).values({ role, email: email + "@example.test", set_by: "CEO", set_at: at });
  const assign = async (initiative_key: string, role: string, name: string) =>
    (await q.insert(t.projectRole).values({ initiative_key, role, email: name + "@example.test", assigned_by: "CEO", assigned_at: at }).returning())[0]!;
  const holder = await assign(key, "pm", "manager");
  await assign(key, "sponsor", "lead");
  await q.insert(t.staffGrant).values({ kind: "deputy", grantee: "cover@example.test", release_id: releaseId, role: "pm",
    holder: holder.email, holder_role_id: holder.id, decisions: '["record_popia"]', appointed_by: "lead", appointed_at: at });
  const run = (action: PopiaAction, caller = pm, target: Omit<Parameters<typeof reviewPopia>[3], "action"> = scope) =>
    reviewPopia(s, directory, caller, { ...target, action });
  const view = (caller = pm) => popiaView(s, directory, caller.personId, scope);
  const initial = await view();
  expect(initial.rows).toHaveLength(14);
  expect(await q.select().from(t.popiaItem)).toHaveLength(0);
  const id = "POP-1";
  const mark = { type: "mark", ids: [id] as string[], revisions: Object.fromEntries(initial.rows.map(row => [row.id, row.revision])) } as const;
  const record = { type: "record", id, revision: 2, applicable: true, keep: [] as string[], title: "Log", note: "Shipping review", reason: "" } as const;
  const sign = { type: "sign", id, revision: 3, decision: "cleared" } as const;
  const reopen = { type: "reopen", id, revision: 4, reason: "Correct the log" } as const;
  await expect(run(mark, other)).rejects.toThrow("owner");
  await assign(practice.key, "pm", "other");
  for (const caller of [requester, sponsor, deputy, other, io]) {
    for (const action of [mark, record]) await expect(run(action, caller)).rejects.toThrow("owner");
    if (caller !== io) await expect(run(reopen, caller)).rejects.toThrow("Only the assigned");
  }
  await expect(run(mark, await login("manager", "jasper-smoke"))).rejects.toThrow("Invalid session");
  await expect(run(mark, pm, { ...scope, workspace: "test" })).rejects.toThrow("workspace");
  await expect(run(mark, other, { ...demo, workspace: "live" })).rejects.toThrow("workspace");
  await expect(run(mark, pm, { ...scope, revision: 0 })).rejects.toThrow("Stale request");
  await run(mark, other, demo);
  await run(record, other, demo);
  const [doc] = await q.select().from(t.item).where(eq(t.item.title, "Log"));
  const practiceData = async () => [
    sortPracticeRows(await q.select().from(t.popiaItem).where(eq(t.popiaItem.initiative, practice.key))),
    sortPracticeRows(await q.select().from(t.popiaHistory).where(eq(t.popiaHistory.initiative, practice.key))),
    await q.select().from(t.item).where(eq(t.item.id, doc!.id)),
  ];
  const untouched = await practiceData();
  const race = await Promise.allSettled([run(mark), run(mark)]);
  expect(race.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(await q.select().from(t.popiaItem).where(eq(t.popiaItem.initiative, key))).toHaveLength(14);
  const counts = async () => [
    (await q.select().from(t.popiaHistory)).length, (await q.select().from(t.item)).length,
    (await q.select().from(t.event).where(eq(t.event.type, "jasper.write"))).length,
  ];
  const before = await counts();
  await expect(run(mark)).rejects.toThrow("Stale");
  await expect(run({ ...record, revision: 1 })).rejects.toThrow("Stale");
  await expect(run({ ...record, keep: [doc!.id] })).rejects.toThrow("Invalid evidence");
  await expect(run({ ...record, note: testId() })).rejects.toThrow("ID number");
  await expect(run({ ...record, note: "1234567890" })).rejects.toThrow("held");
  expect((await q.select().from(t.heldInput))[0]?.target).toBe(releaseId + "/" + id + ":other");
  expect(await counts()).toEqual(before);
  const intake = (action: ReviewAction, caller = sponsor, revision = 1) => reviewIntake(s, directory, caller, { ...scope, revision, action });
  const start = { type: "start_discovery" } as const;
  await intake({ type: "budget", value: "Two days" });
  await intake({ type: "check", checkedOn: "2026-12-01", dueOn: "2026-12-15" }, pm);
  await expect(intake(start)).rejects.toThrow("POPIA");
  await expect(intake({ type: "budget", value: "1234567890" })).rejects.toThrow("held");
  await expect(run(record)).rejects.toThrow("Intake hold");
  expect((await view()).canRecord).toBe(false);
  expect((await view(io)).readOnly).toContain("hold");
  const hold = t.heldInput;
  await q.update(hold).set({ expires_at: "2000-01-01T00:00:00.000Z" }).where(eq(hold.target, "intake:" + releaseId + ":other"));
  expect((await view()).canRecord).toBe(true);
  expect((await q.select().from(hold).where(eq(hold.target, "intake:" + releaseId + ":other")))[0]?.state).toBe("purged");
  await run(record);
  await expect(intake(start)).rejects.toThrow("POPIA");
  await expect(run(sign)).rejects.toThrow("role");
  await q.insert(t.staffGrant).values({ kind: "deputy_io", grantee: holder.email, appointed_by: "officer", appointed_at: at });
  await expect(run(sign)).rejects.toThrow("own record");
  await expect(run({ ...sign, revision: 2 }, io)).rejects.toThrow("Stale");
  await run({ ...sign, decision: "adverse" }, io);
  await expect(intake(start)).rejects.toThrow("POPIA");
  await expect(run({ ...reopen, revision: 3 })).rejects.toThrow("Stale");
  const signed = await counts();
  await expect(run({ ...record, revision: 4 })).rejects.toThrow("already signed");
  expect(await counts()).toEqual(signed);
  await run(reopen);
  await expect(intake(start)).rejects.toThrow("POPIA");
  await expect(run({ ...sign, revision: 5 }, io)).rejects.toThrow("record this item again");
  await run({ ...record, revision: 5 });
  await q.insert(t.staffGrant).values({ kind: "deputy_io", grantee: "cover@example.test", appointed_by: "officer", appointed_at: at });
  await run({ ...sign, revision: 6 }, deputy);
  const history = (await q.select().from(t.popiaHistory).where(eq(t.popiaHistory.initiative, key)))
    .filter(row => row.pop_id === id).sort((a, b) => JSON.parse(a.payload).revision - JSON.parse(b.payload).revision);
  expect(history.map(row => row.action)).toEqual(["open", "mark", "record", "sign", "reopen", "record", "sign"]);
  await intake({ type: "send_back", reason: "Clarify volume" });
  expect((await view()).readOnly).toContain("new version");
  await expect(run(mark)).rejects.toThrow("new version");
  await saveRequest(s, directory, requester, { ...scope, fields: { ...fields, volume: "Ten daily" } });
  expect((await view()).rows[0]).toMatchObject({ status: "Cleared", detail: { changed: true } });
  await expect(run(mark)).rejects.toThrow("Stale request");
  await intake(start, sponsor, 2);
  const release = t.initiativeRelease;
  const change = (stage: number, state: "active" | "paused" | "closed" = "active") =>
    q.update(release).set({ stage, state }).where(eq(release.id, releaseId));
  for (const row of (await view()).rows.slice(1)) {
    if (row.id === "POP-3") await change(3);
    await run({ ...record, id: row.id, revision: 1, applicable: false, reason: "No data" });
    await run({ ...sign, id: row.id, revision: 2, decision: "not_applicable" }, io);
  }
  expect((await popiaCheck6(s, scope)).allowed).toBe(true);
  expect(await practiceData()).toEqual(untouched);
  await q.insert(t.packageSnapshot).values({ id: "snapshot", release_id: releaseId, n: 1, doc_item_id: doc!.id,
    doc_version: 1, frozen_by: holder.email, person_id: pm.personId, frozen_at: new Date().toISOString() });
  await expect(run(mark)).rejects.toThrow("frozen");
  for (const [stage, state] of [[2, "paused"], [2, "closed"], [4, "active"]] as const) {
    await change(stage, state);
    await expect(run(mark)).rejects.toThrow("active release");
  }
}
