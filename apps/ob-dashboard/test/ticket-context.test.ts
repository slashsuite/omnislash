import { expect, test } from "bun:test";
import { freshDb, registerTestProject } from "../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { and, eq } from "../../cli/src/db/orm.ts";
import { itemDetail } from "../../cli/src/detail.ts";
import { addLink, addTags, createItem } from "../../cli/src/items.ts";
import { roadmapAddMember } from "../../cli/src/api/handlers.ts";
import { blockItem, closeItem, startItem } from "../../cli/src/workflow.ts";
import { assignRef } from "../../cli/src/refs.ts";
import { transitionItem } from "../../../platform/dashboard-kit/src/server/writes.ts";
import { enrichTicket } from "../src/server/ticket-context.ts";

async function world() {
  const store = sqliteStoreFor(freshDb());
  for (const name of ["garden", "other"]) await registerTestProject(store, { name, kind: "side" });
  const make = (title: string, type = "task", projectId = "garden") =>
    createItem(store, { type, title, projectId, priority: 2 });
  const read = async (id: string, directory?: string) => (await enrichTicket(store, await itemDetail(store, id), directory)).context!;
  const link = store.t.itemLink;
  // There is no public inverse of addLink. Remove just this fixture edge.
  const remove = (from: string, to: string) => store.q.delete(link).where(and(eq(link.fromItem, from),
    eq(link.toItem, to), eq(link.relType, "roadmap_member")));
  return { store, make, read, remove };
}

test("only direct local members count, in roadmap order, through moves, closure and removal", async () => {
  const { store, make, read, remove } = await world();
  const roadmap = await make("Plan", "roadmap");
  const parent = await make("Workstream");
  const first = await make("First");
  const second = await make("Second");
  const third = await make("Third");
  const other = await make("Elsewhere", "task", "other");
  expect((await read(roadmap)).epic).toEqual({ done: 0, members: [] });
  await addLink(store, other, "roadmap_member", parent);
  await addLink(store, parent, "roadmap_member", parent);
  await addLink(store, first, "spun_off_from", parent);
  await addLink(store, first, "blocks", parent);
  expect((await read(parent)).epic).toBeNull();
  expect((await read(parent, "ungrouped")).directory?.map(r => r.id)).toEqual([third, second, first, parent]);
  await roadmapAddMember(store, roadmap, { item_id: third, position: 1 });
  await roadmapAddMember(store, roadmap, { item_id: second });
  await roadmapAddMember(store, roadmap, { item_id: first });
  const members = async () => (await read(roadmap)).epic!.members.map(m => m.id);
  expect(await members()).toEqual([third, first, second]);
  await roadmapAddMember(store, roadmap, { item_id: second, position: 0 });
  expect(await members()).toEqual([second, third, first]);
  await addLink(store, first, "roadmap_member", parent);
  await addLink(store, first, "roadmap_member", parent);
  expect((await read(first)).parents.map(r => r.id).sort()).toEqual([roadmap, parent].sort());
  await closeItem(store, first);
  expect((await read(roadmap)).epic?.done).toBe(1);
  expect((await read(parent)).epic?.done).toBe(1);
  await remove(first, roadmap);
  expect((await read(roadmap)).epic?.done).toBe(0);
  expect((await read(parent)).epic?.members).toHaveLength(1);
  await addLink(store, parent, "roadmap_member", first);
  expect((await read(parent)).parents.map(r => r.id)).toEqual([first]);
  await remove(first, parent);
  expect((await read(parent)).epic).toBeNull();
  expect((await read(first, "epics")).directory?.map(r => r.id)).toEqual([first, roadmap]);
  expect((await read(parent)).current.blockers).toEqual([]);
});

test("the latest dispatch follows stable identity and an enriched guarded write keeps links and decision state", async () => {
  const { store, make, read } = await world();
  const member = await make("Member");
  const parent = await make("Group");
  const dep = await make("Dependency", "task", "other");
  await addLink(store, member, "roadmap_member", parent);
  await addLink(store, dep, "blocks", member);
  const ref = await assignRef(store, member, "APP");
  const dependency = await assignRef(store, dep, "EXT");
  const run = (item_id: string | null, ticket_ref: string, status: string, phase: string | null) =>
    store.q.insert(store.t.spinoff).values({ item_id, ticket_ref, status, phase, request_at: "t", repo: "garden",
      worktree: "", branch: "work", mode: "interactive", brief: "", agent_id: "Ada" });
  await run(null, ref, "launched", null);
  expect((await read(member)).current).toMatchObject({ phase: "building", agent: "Ada", decision: null });
  await run(member, "old", "ready-for-gate", "owner_merge_call");
  await run(dep, ref, "launched", "reviewing");
  expect((await read(parent)).epic?.members[0]).toMatchObject({ decision: "merge", blockers: [dependency], agent: null });
  await run(member, ref, "merged", null);
  await addTags(store, member, ["needs-owner"]);
  const request = new Request("https://example.test", { headers: { origin: "https://example.test" } });
  const after = await enrichTicket(store, await transitionItem({ request, store: async () => store }, { id: member, action: "start" }));
  expect(after.status).toBe("in_progress");
  expect(after.context?.current).toMatchObject({ phase: null, decision: "owner", blockers: [dependency] });
  expect(after.context?.parents[0]?.id).toBe(parent);
  expect(after.links[0]?.other).toBe(dependency);
  await closeItem(store, member);
  expect((await read(member)).current).toMatchObject({ phase: null, decision: null, blockers: [] });
});

test("the recorded dispatch score survives closure without importing its assignment or inferring an urgent raise", async () => {
  const { store, make, read } = await world();
  const id = await make("Rated");
  const ref = await assignRef(store, id, "APP");
  const dispatch = (complexity: number | null, tier: string | null) => store.q.insert(store.t.spinoff).values({
    item_id: id, ticket_ref: ref, status: "merged", agent_id: "Previous", request_at: "t", repo: "garden",
    worktree: "", branch: "rated", mode: "interactive", brief: "", complexity, tier, effort: "medium",
  });
  expect((await read(id)).current).toMatchObject({ complexity: null, tier: null });
  await dispatch(null, "simple");
  expect((await read(id)).current).toMatchObject({ complexity: null, tier: "simple" });
  await dispatch(6, null);
  expect((await read(id)).current).toMatchObject({ complexity: 6, tier: null });
  await dispatch(7, "complex");
  await closeItem(store, id);
  expect((await read(id)).current).toMatchObject({ complexity: 7, tier: "complex", phase: null, agent: null });
});

test("an abandoned trial leg preserves the live merge decision and a past block stays in history", async () => {
  const { store, make, read } = await world();
  const id = await make("Trial");
  await blockItem(store, id, "Waiting", "Alex");
  expect((await read(id)).current.blockers).toEqual(["Waiting · Alex"]);
  await startItem(store, id);
  const run = { item_id: id, ticket_ref: await assignRef(store, id, "APP"), request_at: "t", repo: "garden",
    worktree: "", mode: "interactive", brief: "", complexity: 7, tier: "complex" };
  await store.q.insert(store.t.spinoff).values([
    { ...run, branch: "a", trial_leg: "a", status: "ready-for-gate", phase: "owner_merge_call" },
    { ...run, branch: "b", trial_leg: "b", status: "failed", error: "abandoned: lost trial" },
  ]);
  expect((await read(id)).current).toMatchObject({ phase: "owner_merge_call", decision: "merge", blockers: [] });
});

test("a stale merge phase cannot request a decision or displace the live trial leg", async () => {
  const { store, make, read } = await world();
  const id = await make("Trial");
  const run = { item_id: id, ticket_ref: await assignRef(store, id, "APP"), request_at: "t", repo: "garden",
    worktree: "", mode: "interactive", brief: "", phase: "owner_merge_call" };
  await store.q.insert(store.t.spinoff).values([
    { ...run, branch: "a", trial_leg: "a", status: "failed" },
    { ...run, branch: "b", trial_leg: "b", status: "launched" },
  ]);
  expect((await read(id)).current).toMatchObject({ phase: "building", decision: null });
  await store.q.update(store.t.spinoff).set({ phase: null }).where(eq(store.t.spinoff.status, "failed"));
  expect((await read(id)).current).toMatchObject({ phase: "building", decision: null });
});
