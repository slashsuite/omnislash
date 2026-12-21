import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../../../cli/src/db/store.ts";
import { RELEASE_STAGES, openRelease, setReleaseState } from "../../../../cli/src/releases.ts";
import { bootstrapCeo } from "../../../../cli/src/staff.ts";
import { freshDb } from "../../../../cli/test/helpers.ts";
import { seedRegister } from "../../../../cli/test/release-story.ts";
import { CARDS_PER_STAGE, projectsHome } from "./projects-home.server.ts";

async function seeded() {
  const store = sqliteStoreFor(freshDb());
  await seedRegister(store);
  return store;
}

test("the 20 May story shows every active release by stage with the register counts", async () => {
  const home = await projectsHome(await seeded());
  expect(home.counts).toEqual({ initiatives: 13, active: 14, paused: 0, closed: 1 });
  expect(home.stages.map((s) => [s.stage, s.name])).toEqual(Object.entries(RELEASE_STAGES).map(([n, name]) => [Number(n), name]));
  expect(home.stages.map((s) => s.count)).toEqual([2, 1, 4, 1, 2, 2, 2]);
  expect(home.stages[0]!.cards).toEqual([
    { id: "PRJ-30/R1", business: "Sales", title: "Initiative 30" },
    { id: "PRJ-1/R1", business: "Jasper", title: "Initiative 1" },
  ]);
  expect(home.stages.flatMap((s) => s.cards.map((c) => c.id))).not.toContain("PRJ-6/R1");
  expect(home.stages.every((s) => s.showing === "" && s.cards.length === s.count)).toBe(true);
  expect(CARDS_PER_STAGE).toBe(5);
});

test("a column cut to fewer cards says how many it shows", async () => {
  const home = await projectsHome(await seeded(), 2);
  expect(home.stages[2]).toMatchObject({ count: 4, showing: "showing 2 of 4" });
  expect(home.stages[2]!.cards).toHaveLength(2);
  expect(home.stages.map((s) => s.count)).toEqual([2, 1, 4, 1, 2, 2, 2]);
});

test("a paused release counts as paused and has no card", async () => {
  const store = await seeded();
  await setReleaseState(store, "PRJ-18/R1", { from: "active", to: "paused" });
  const home = await projectsHome(store);
  expect(home.counts).toEqual({ initiatives: 13, active: 13, paused: 1, closed: 1 });
  expect(home.list.some(r => r.id === "PRJ-18/R1")).toBe(false);
  expect(home.stages[3]).toMatchObject({ count: 0, cards: [], showing: "" });
});

test("no individual evidence leaves the server", async () => {
  const store = await seeded();
  const email = "sam@example.com";
  await bootstrapCeo(store, { employment: async () => "active" }, email);
  await setReleaseState(store, "PRJ-11/R1", { from: "active", to: "closed", reason: `evidence-marker ${email}` });
  const home = await projectsHome(store);
  const text = JSON.stringify(home);
  expect(text).not.toContain("evidence-marker");
  expect(text).not.toContain(email);
  expect(home.counts).toEqual({ initiatives: 13, active: 13, paused: 0, closed: 2 });
  expect(home.stages[0]!.cards[0]).toEqual({ id: "PRJ-30/R1", business: "Sales", title: "Initiative 30" });
  expect(Object.keys(home.stages[0]!)).toEqual(["stage", "name", "count", "cards", "showing"]);
});

test("the list keeps register order and all Intake cards on page one regardless of the board cap", async () => {
  const store = await seeded();
  for (let n = 0; n < 4; n++) await openRelease(store, "PRJ-1", { stage: 1, at: "2026-05-11" });
  const home = await projectsHome(store, 5, "live", Date.parse("2026-05-04T23:59:59Z"));
  expect(home.list).toHaveLength(18);
  expect(home.list[0]).toEqual({ id: "PRJ-30/R1", title: "Initiative 30", business: "Sales", stage: 1, days: 3 });
  expect(home.list[1]?.days).toBe(0);
  expect(home.list.slice(0, 5).map(r => r.id)).toEqual(home.stages[0]!.cards.map(c => c.id));
  expect(home.list[5]?.stage).toBe(1);
  expect(home.list[6]?.stage).toBe(2);
  await store.q.update(store.t.initiativeRelease).set({ stage_entered_at: "unknown" });
  expect((await projectsHome(store)).list.every(row => row.days === null)).toBe(true);
  expect((await projectsHome(store, 5, "test")).list).toEqual([]);
});
