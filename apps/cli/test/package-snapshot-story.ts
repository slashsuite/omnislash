import { expect, setSystemTime } from "bun:test";
import { eq } from "drizzle-orm";
import { planAdd, planRead, planResolve, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { createItem, editItem, getItem } from "../src/items.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { compareSnapshot, freezeSnapshot, listSnapshots, showSnapshot } from "../src/package-snapshot.ts";
import { openChecklist } from "../src/popia.ts";
import { moveRelease } from "../src/releases.ts";
import { assignProjectRole, bootstrapCeo, setCompanyRole, type StaffDirectory } from "../src/staff.ts";
import { registerTestProject } from "./helpers.ts";
import { at, ceo, initiative, key, sponsor } from "./staff-story.ts";

export async function preparePackage(s: Store) {
  const releaseId = key + "/R1", id = releaseId + "/S-9";
  const directory: StaffDirectory = { employment: async () => "active" };
  const pm = "manager@example.test", owner = "owner@example.test";
  const signIn = (email: string) => createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  const personId = await signIn(pm), ownerId = await signIn(owner);
  await initiative(s, key, 14);
  await moveRelease(s, releaseId, { fromStage: 1, toStage: 3 });
  await bootstrapCeo(s, directory, ceo, at);
  await setCompanyRole(s, directory, ceo, "pm", pm, at);
  await assignProjectRole(s, directory, ceo, key, "sponsor", sponsor, at);
  await assignProjectRole(s, directory, sponsor, key, "business_owner", owner, at);
  await assignProjectRole(s, directory, sponsor, key, "pm", pm, at);
  await registerTestProject(s, { name: "intake", kind: "home" });
  const rel = { initiative: key, release: "R1" };
  const add = (kind: string, title: string) => planAdd(s, {
    ...rel, project: "intake", kind, title,
    ...(kind === "requirement" ? { priority: "must" } : kind === "criterion" ? { covers: "F1" } : {}),
  });
  for (const [kind, count] of [["scope", 7], ["requirement", 9], ["criterion", 13]] as const)
    for (let n = 1; n <= count; n++) await add(kind, kind + " " + n);
  await openChecklist(s, rel, { email: pm, roles: ["pm"], session: true });
  const doc = await createItem(s, { type: "reference", title: "Package" });
  for (let n = 2; n <= 9; n++) await editItem(s, doc, { body: "Version " + n });
  const { packageSnapshot: p, event: e } = s.t;
  const actor = "person:" + personId;
  for (let n = 1; n <= 8; n++) await s.q.insert(p).values({
    id: releaseId + "/S-" + n, n, doc_item_id: doc, doc_version: n, release_id: releaseId,
    frozen_at: at, frozen_by: actor, person_id: personId,
  });
  const input = { releaseId, doc, docVersion: 9 };
  const freeze = (patch = {}) => freezeSnapshot(s, { directory }, { personId }, { ...input, ...patch });
  const events = () => s.q.select().from(e).where(eq(e.type, "jasper.write")).orderBy(e.id);
  const f3 = (await planRead(s, key + ":F3")).id;
  return { id, releaseId, doc, directory, personId, ownerId, actor, input, events, f3, add, freeze };
}

export async function packageSnapshotStory(s: Store) {
  const { id, releaseId, doc, directory, personId, ownerId, actor, input, events, f3, add, freeze } = await preparePackage(s);
  await expect(freezeSnapshot(s, {}, { by: "admin" }, input)).rejects.toThrow("snapshot.freeze is a decision and needs a signed-in person");
  await expect(freezeSnapshot(s, { directory }, { personId: ownerId }, input)).rejects.toThrow("Decision role required");
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await expect(freeze()).rejects.toThrow(releaseId + " is not an active release in Scoping");
  await moveRelease(s, releaseId, { fromStage: 4, toStage: 3 });
  await expect(freeze({ docVersion: 8 })).rejects.toThrow("changed since you read it");
  await expect(freeze({ doc: f3 })).rejects.toThrow("--expect-version applies to reference documents only");
  await expect(freeze({ doc: "missing" })).rejects.toThrow("no doc 'missing'");
  await expect(freeze({ releaseId: key + "/R2" })).rejects.toThrow("A known release is required.");
  expect(await events()).toHaveLength(0);
  expect(await listSnapshots(s, releaseId)).toHaveLength(8);
  const action = await add("action", "Send instructions");
  const frozen_at = "2027-01-12T09:00:00.000Z";
  const updated = (await getItem(s, doc))!.updated_at;
  setSystemTime(new Date(frozen_at));
  try {
    expect(await freeze()).toMatchObject({ id, frozen_at, doc_version: 9, person_id: personId, frozen_by: actor, item_count: 43 });
  } finally {
    setSystemTime();
  }
  expect((await getItem(s, doc))!.updated_at).toBe(updated);
  expect(await events()).toMatchObject([{ source: "jasper", actor }]);
  expect((await listSnapshots(s, releaseId))[0]).toMatchObject({ id, item_count: 43 });
  await expect(listSnapshots(s, key + "/R2")).rejects.toThrow("no release");
  await expect(showSnapshot(s, "unknown")).rejects.toThrow("no snapshot 'unknown'");
  const before = await compareSnapshot(s, id);
  expect(before.some(i => i.key === action.key)).toBe(false);
  await planResolve(s, action.id, { expect: 1 });
  expect(await compareSnapshot(s, id)).toEqual(before);
  await planSet(s, f3, { expect: 1, title: "Updated" });
  await add("scope", "Additional scope");
  await add("requirement", "Additional requirement");
  await planSet(s, (await planRead(s, key + ":F9")).id, { expect: 1, release: "R2" });
  const { items } = await showSnapshot(s, id);
  expect(items.filter(i => i.source === "planning")).toHaveLength(29);
  expect(items.filter(i => i.source === "popia")).toHaveLength(14);
  for (const item of items) {
    expect(item.revision).toBe(1);
    expect(item.content).toHaveProperty(item.source === "planning" ? "title" : "discovery");
  }
  expect(items[9]?.key).toBe("AC10");
  expect(items.find(i => i.key === "F3")?.content.title).toBe("requirement 3");
  const changes = await compareSnapshot(s, id);
  expect(changes).toHaveLength(45);
  expect(changes.find(i => i.key === "F3")).toMatchObject({ status: "changed", frozen_revision: 1, current_revision: 2 });
  for (const [key, status] of Object.entries({ S8: "new", F10: "new", S1: "same", F9: "gone" }))
    expect(changes.find(i => i.key === key)?.status).toBe(status);
  await expect(compareSnapshot(s, id, ["S8", "S99"])).rejects.toThrow(`S99 is not in ${id} and is not an item of ${releaseId}`);
  const { item, project } = s.t;
  const ref = "LOCAL" + "-9";
  await s.q.update(item).set({ project_id: "intake", ref }).where(eq(item.id, doc));
  const history = () => listSnapshots(s, releaseId);
  const rows = await history();
  expect(rows.map(row => [row.n, row.doc_version, row.doc_ref, row.item_count])).toEqual(
    Array.from({ length: 9 }, (_, index) => [9 - index, 9 - index, ref, index ? 0 : 43]),
  );
  await s.q.update(project).set({ status: "moving" }).where(eq(project.id, "intake"));
  expect((await history())[0]).toMatchObject({ id, item_count: 43, doc_ref: null });
  await s.q.update(project).set({ status: "active" }).where(eq(project.id, "intake"));
  const other = (await planRead(s, key + ":F9")).id;
  await registerTestProject(s, { name: "other", kind: "side" });
  for (const project_id of ["other", null]) {
    await s.q.update(item).set({ project_id }).where(eq(item.id, other));
    expect((await history())[0]?.doc_ref).toBeNull();
  }
  await s.q.update(item).set({ project_id: "intake" }).where(eq(item.id, other));
  expect((await history())[0]?.doc_ref).toBe(ref);
  return { freeze, f3, releaseId, directory, personId };
}
