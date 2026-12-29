import { describe, expect, test } from "bun:test";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { eq } from "../../cli/src/db/orm.ts";
import { addLink, addTags, createItem } from "../../cli/src/items.ts";
import { freshDb, registerTestProject } from "../../cli/test/helpers.ts";
import { focusIdentity, focusView } from "../src/server/focus-view.ts";

const identity = { handle: "alex", timeZone: "Africa/Johannesburg" };
const now = new Date("2026-12-28T22:30:00Z");

async function fixture() {
  const store = sqliteStoreFor(freshDb());
  await registerTestProject(store, { name: "demo", kind: "side" });
  const make = async (title: string, tag: string, status = "open", priority = 2) => {
    const id = await createItem(store, { type: "task", title, projectId: "demo", status, priority });
    await addTags(store, id, [tag]);
    return id;
  };
  return { store, make };
}

describe("Today’s Focus identity", () => {
  test("only the configured signed-in staff account gets a validated planning identity", () => {
    const env = {
      OMNISLASH_FOCUS_EMAIL: "alex@example.test",
      OMNISLASH_FOCUS_HANDLE: identity.handle,
      OMNISLASH_FOCUS_TIME_ZONE: identity.timeZone,
    };
    const staff = { email: "alex@example.test", staff: {} };
    expect(focusIdentity(staff, env)).toEqual(identity);
    expect(focusIdentity(undefined, env)).toBeNull();
    expect(focusIdentity({ ...staff, staff: null }, env)).toBeNull();
    expect(focusIdentity({ ...staff, email: "alex2@example.test" }, env)).toBeNull();
    expect(focusIdentity(staff, { ...env, OMNISLASH_FOCUS_TIME_ZONE: "unknown" })).toBeNull();
  });
});

describe("Today’s Focus data", () => {
  test("keeps missing and stale distinct at the viewer's local midnight", async () => {
    const { store, make } = await fixture();
    await make("Focus for 2026-12-29: Someone else", "day-focus:other");
    expect((await focusView(store, identity, now)).state).toBe("missing");
    await make("Focus for 2026-12-28: Previous plan", "day-focus:alex");
    expect(await focusView(store, identity, now)).toMatchObject({ state: "stale", date: "2026-12-29", previousDate: "2026-12-28" });
    await make("Focus for 2026-12-29: Approved dispatch handoff", "day-focus:alex");
    expect(await focusView(store, identity, now)).toMatchObject({ state: "current", rows: [], plan: { goal: "Approved dispatch handoff" } });
  });

  test("assigns exact-tagged work to one section and shows direct open dependencies", async () => {
    const { store, make } = await fixture();
    await make("Focus for 2026-12-29: Approved dispatch handoff", "day-focus:alex");
    const next = await make("Check the latest export", "focus:alex");
    const active = await make("Package the export", "focus:alex");
    const review = await make("Review the operating checklist", "focus:alex");
    await addTags(store, review, ["spike", "needs-owner"]);
    const closed = await make("Confirm the pilot", "focus:alex", "done");
    const beforeMidnight = await make("Confirm yesterday’s pilot", "focus:alex", "done");
    await make("Excluded urgent exception", "focus:other", "open", 1);
    await store.q.update(store.t.item).set({ closed_at: "2026-12-28T22:00:00.000Z" }).where(eq(store.t.item.id, closed));
    await store.q.update(store.t.item).set({ closed_at: "2026-12-28T21:59:59.999Z" }).where(eq(store.t.item.id, beforeMidnight));
    await store.q.insert(store.t.spinoff).values({
      item_id: active, ticket_ref: active, repo: "demo", branch: "fixture", worktree: "",
      status: "launched", phase: "pr_ci", request_at: now.toISOString(), brief: "", mode: "interactive",
    });
    await addLink(store, active, "blocks", next);
    const view = await focusView(store, identity, now);
    if (view.state !== "current") throw new Error("Expected the current plan");
    expect(new Map(view.rows.map(({ id, section }) => [id, section]))).toEqual(new Map([
      [next, "next"], [active, "active"], [review, "review"], [closed, "done"],
    ]));
    expect(view.rows.find((row) => row.id === next)).toMatchObject({ label: "Dependency open", dependencies: [{ id: active }] });
    expect(view.rows.find((row) => row.id === active)?.label).toBe("PR checks");
  });
});
