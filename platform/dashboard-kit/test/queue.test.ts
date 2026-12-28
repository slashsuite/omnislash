// OS-25: the Queue page's read. Each band's order is `ob next --project`'s with Today set aside, every band shows
// (empty ones too), a Today item is marked in its place, and the kit's own write mapping (top with a priority,
// setPriority) moves items the way the page asks. The core order moves have their own tests. In-memory sqlite, no network.
import { describe, expect, test } from "bun:test";
import { eq } from "../../../apps/cli/src/db/orm.ts";
import { freshDb, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { addTags, createItem, itemsStamp } from "../../../apps/cli/src/items.ts";
import { setTodayRank } from "../../../apps/cli/src/workflow.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { nextWorklist } from "../../../apps/cli/src/worklist.ts";
import { addTeam } from "../../../apps/cli/src/team.ts";
import { ALL_TEAMS, OTHER_GROUP, projectGroups, resolveScope } from "../src/server/groups.ts";
import { queueView } from "../src/server/queue.ts";
import { setPriority, setQueueOrder } from "../src/server/writes.ts";

const same = new Request("http://127.0.0.1/_serverFn/x", { method: "POST", headers: { "sec-fetch-site": "same-origin" } });

async function world() {
  const store = sqliteStoreFor(freshDb());
  await registerTestProject(store, { name: "omnislash", kind: "side" });
  await registerTestProject(store, { name: "other", kind: "side" });
  let n = 0;
  const mk = async (title: string, priority: number | null, project = "omnislash") => {
    const id = await createItem(store, { type: "task", title, projectId: project, priority });
    const at = `2026-01-01T00:00:${String(++n).padStart(2, "0")}.000Z`;
    await store.q.update(store.t.item).set({ updated_at: at, created_at: at }).where(eq(store.t.item.id, id));
    return id;
  };
  return { store, mk, ctx: { request: same, store: async () => store } };
}

const titles = (v: Awaited<ReturnType<typeof queueView>>) => Object.fromEntries(v.bands.map((b) => [b.name, b.items.map((i) => i.title)]));

describe("queueView", () => {
  test("every band best first, each in ob next order with Today set aside", async () => {
    const { store, mk } = await world();
    await mk("m1", 3);
    await mk("h1", 2);
    const today = await mk("m2", 3);
    await mk("u1", 1);
    await mk("none-in-focus", null);
    await mk("elsewhere", 2, "other");
    await setConfig(store, "focus_project", "omnislash");
    await setTodayRank(store, today, 1);

    const v = await queueView(store, { project: "omnislash" });
    expect(v.project!.id).toBe("omnislash");
    expect(v.itemsStamp).toBe(await itemsStamp(store));
    expect(v.bands.map((b) => b.name)).toEqual(["critical", "urgent", "flake", "high", "medium", "low", "none"]);
    // No priority in the focus project counts as high, as in ob next.
    expect(titles(v)).toEqual({ critical: [], urgent: ["u1"], flake: [], high: ["none-in-focus", "h1"], medium: ["m2", "m1"], low: [], none: [] });
    expect(v.bands.find((b) => b.name === "medium")!.items.map((i) => i.today)).toEqual([true, false]);

    // Parity: ob next's order with the Today items lifted out of the top is the page's order, band after band.
    const next = (await nextWorklist(store, { project: "omnislash" })).items.filter((i) => i.today_rank === null).map((i) => i.title);
    expect(v.bands.flatMap((b) => b.items.filter((i) => !i.today).map((i) => i.title))).toEqual(next);
  });

  test("holds work items only: a task and a linear_ref, never a learning, a job application, a roadmap or a decision", async () => {
    const { store, mk } = await world();
    await mk("a task", 3);
    for (const [type, title] of [
      ["linear_ref", "a linear ref"],
      ["learning", "a learning"],
      ["hunt_application", "a job application"],
      ["roadmap", "a roadmap"],
      ["decision", "a draft decision"],
    ] as const) {
      await createItem(store, { type, title, projectId: "omnislash", priority: 3 });
    }
    const v = await queueView(store, { project: "omnislash" });
    expect(v.bands.flatMap((b) => b.items.map((i) => i.title)).sort()).toEqual(["a linear ref", "a task"]);
  });

  test("names another project, carries tags, and refuses an unknown one", async () => {
    const { store, mk } = await world();
    const id = await mk("elsewhere", 4, "other");
    await addTags(store, id, ["ui", "dashboard"]);
    const v = await queueView(store, { project: "other" });
    expect(v.group.projects.map((p) => p.id).sort()).toEqual(["omnislash", "other"]);
    expect(v.bands.find((b) => b.name === "low")!.items[0]!.tags).toEqual(["dashboard", "ui"]);
    await expect(queueView(store, { project: "nope" })).rejects.toThrow("no project 'nope'");
  });
});

describe("the queue writes", () => {
  test("a drop on an empty band is top with its priority; setPriority moves the item's band", async () => {
    const { store, mk, ctx } = await world();
    const a = await mk("a", 3);
    await setQueueOrder(ctx, { id: a, move: { top: true, priority: 4 } });
    expect(titles(await queueView(store)).low).toEqual(["a"]);
    const d = await setPriority(ctx, { id: a, priority: 6 });
    expect(d.priority).toBe("critical");
    expect(titles(await queueView(store)).critical).toEqual(["a"]);
  });

  test("OS-26: setPriority and a band-crossing order each leave one trail event as dashboard; a no-op none", async () => {
    const { store, mk, ctx } = await world();
    const a = await mk("a", 3);
    await setPriority(ctx, { id: a, priority: 3 });
    await setPriority(ctx, { id: a, priority: 1 });
    await setQueueOrder(ctx, { id: a, move: { top: true, priority: 4 } });
    const trail = (await decisionsForItem(store, a)).map((d) => `${d.kind} ${d.who} ${d.from}→${d.to}`);
    expect(trail).toEqual(["priority dashboard urgent→low", "priority dashboard medium→urgent"]);
  });
});

describe("itemsStamp", () => {
  test("moves on an ob order and on an add, so the live snapshot pushes", async () => {
    const { store, mk, ctx } = await world();
    const a = await mk("a", 3);
    const b = await mk("b", 3);
    const before = await itemsStamp(store);
    expect(before).toBe("2@2026-01-01T00:00:02.000Z");
    await setQueueOrder(ctx, { id: a, move: { before: b } });
    const moved = await itemsStamp(store);
    expect(moved).not.toBe(before);
    await mk("c", 3);
    expect(await itemsStamp(store)).not.toBe(moved);
  });
});

// OS-185: the page opens on a group (a team), its projects merged, and drills into one project on request.
describe("queue by group", () => {
  async function teams() {
    const w = await world();
    await addTeam(w.store, { name: "slash", icon: "⚔️", display_name: "Slash" });
    await addTeam(w.store, { name: "personal", icon: "🏠", display_name: "Personal" });
    await addTeam(w.store, { name: "empty" });
    // world() puts both projects in the test team: omnislash moves to slash, and other is in no team.
    const p = w.store.t.project;
    await w.store.q.update(p).set({ team_name: "slash" }).where(eq(p.id, "omnislash"));
    await w.store.q.update(p).set({ team_name: null }).where(eq(p.id, "other"));
    await registerTestProject(w.store, { name: "taskslash", kind: "side", team: "slash" });
    await registerTestProject(w.store, { name: "budget", kind: "side", team: "personal" });
    return w;
  }

  test("the groups are the teams with projects, by name, then Other for the projects in no team", async () => {
    const { store } = await teams();
    const groups = await projectGroups(store);
    expect(groups.map((g) => [g.id, g.label, g.projects.map((p) => p.id)])).toEqual([
      ["personal", "🏠 Personal", ["budget"]],
      ["slash", "⚔️ Slash", ["omnislash", "taskslash"]],
      [OTHER_GROUP, "Other", ["other"]],
    ]);
  });

  test("a group's queue merges its projects band by band, each row naming its project; others stay out", async () => {
    const { store, mk } = await teams();
    await mk("os-high", 2);
    await mk("ts-high", 2, "taskslash");
    await mk("ts-urgent", 1, "taskslash");
    await mk("budget-high", 2, "budget");
    await mk("other-high", 2, "other");
    const v = await queueView(store, { team: "slash" });
    expect(v.group.id).toBe("slash");
    expect(v.project).toBeNull();
    expect(titles(v)).toMatchObject({ urgent: ["ts-urgent"], high: ["ts-high", "os-high"] });
    expect(v.bands.flatMap((b) => b.items.map((i) => `${i.title}@${i.project.id}`)).sort()).toEqual(["os-high@omnislash", "ts-high@taskslash", "ts-urgent@taskslash"]);

    // The drill down: one project of the group, and a `?project=` link alone stays in All teams with that project narrowed.
    const one = await queueView(store, { team: "slash", project: "taskslash" });
    expect(one.group.id).toBe("slash");
    expect(one.project!.id).toBe("taskslash");
    expect(titles(one)).toMatchObject({ urgent: ["ts-urgent"], high: ["ts-high"] });
    const solo = await queueView(store, { project: "budget" });
    expect(solo.group.id).toBe(ALL_TEAMS);
    expect(solo.group.label).toBe("All teams");
    expect(solo.project!.id).toBe("budget");
    expect(titles(solo).high).toEqual(["budget-high"]);
    // A project outside the named team keeps the named team's scope without leaking the foreign project.
    const mismatch = await queueView(store, { team: "slash", project: "budget" });
    expect(mismatch.group.id).toBe("slash");
    expect(mismatch.project).toBeNull();
    expect(titles(mismatch).high).toEqual(["ts-high", "os-high"]);
    // The projects in no team are their own group.
    expect(titles(await queueView(store, { team: OTHER_GROUP })).high).toEqual(["other-high"]);
  });

  test("a team called other does not swallow the projects in no team", async () => {
    const { store } = await teams();
    await addTeam(store, { name: "other" });
    await registerTestProject(store, { name: "Lab Work", kind: "side", team: "other" });
    const groups = await projectGroups(store);
    expect(groups.map((g) => [g.id, g.projects.map((p) => p.id)]).slice(-2)).toEqual([
      ["slash", ["omnislash", "taskslash"]],
      [OTHER_GROUP, ["other"]],
    ]);
    expect(groups.some((g) => g.id === "other")).toBe(true);
    expect((await queueView(store, { team: OTHER_GROUP, project: "other" })).group.id).toBe(OTHER_GROUP);
    expect((await queueView(store, { project: "other" })).group.id).toBe(ALL_TEAMS);
  });

  test("?project= finds a project by id or by name, not by its display name alone", async () => {
    const { store } = await teams();
    await registerTestProject(store, { name: "Task Board", kind: "side", displayName: "Board", team: "work" });
    expect((await queueView(store, { project: "Task Board" })).project!.id).toBe("task-board");
    expect((await queueView(store, { project: "task-board" })).group.id).toBe(ALL_TEAMS);
    expect((await queueView(store, { team: "work", project: "task-board" })).group.id).toBe("work");
    await expect(queueView(store, { project: "nope" })).rejects.toThrow("no project 'nope'");
  });

  test("no team asked: All teams covers every project sorted by label; an unknown or empty team falls back to All teams", async () => {
    const { store, mk } = await teams();
    await mk("os-high", 2, "omnislash");
    await mk("budget-high", 2, "budget");
    await mk("other-high", 2, "other");
    const all = await queueView(store);
    expect(all.group.id).toBe(ALL_TEAMS);
    expect(all.group.label).toBe("All teams");
    expect(all.group.projects.map((p) => p.id)).toEqual(["budget", "omnislash", "other", "taskslash"]);
    expect(all.project).toBeNull();
    expect(titles(all).high?.slice().sort()).toEqual(["budget-high", "os-high", "other-high"]);
    expect((await queueView(store, { team: "nope" })).group.id).toBe(ALL_TEAMS);
    await setConfig(store, "focus_project", "budget");
    expect((await queueView(store)).group.id).toBe(ALL_TEAMS);
    // A team with no projects is not a group, so asking for it falls back to All teams too.
    expect((await queueView(store, { team: "empty" })).group.id).toBe(ALL_TEAMS);
  });
});

// OS-214: a fresh SQLite tracker has no projects. The Queue and Timeline pages read the scope first, and that used
// to throw "no projects yet", which the built app served as a 500.
describe("a store with no projects", () => {
  test("is an empty scope, not a refusal; a named project is still refused", async () => {
    const store = sqliteStoreFor(freshDb());
    const empty = await resolveScope(store, {});
    expect(empty.group).toEqual({ id: ALL_TEAMS, label: "All teams", projects: [] });
    expect(empty.projectIds).toEqual([]);
    expect(await resolveScope(store, { project: "nope" }).catch((e: Error) => e.message)).toBe("no project 'nope'");
  });
});
