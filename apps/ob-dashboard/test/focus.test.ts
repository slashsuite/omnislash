import { describe, expect, spyOn, test } from "bun:test";
import * as queue from "../../../platform/dashboard-kit/src/server/queue.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { eq } from "../../cli/src/db/orm.ts";
import { addLink, addTags, createItem } from "../../cli/src/items.ts";
import { assignRef } from "../../cli/src/refs.ts";
import { registerAgent } from "../../../platform/cli-coord/src/agent.ts";
import { legTicketFor } from "../../../platform/cli-coord/src/agent-register.ts";
import { freshDb, registerTestProject } from "../../cli/test/helpers.ts";
import { focusIdentity, focusView } from "../src/server/focus-view.ts";

const identity = { handle: "alex", timeZone: "Africa/Johannesburg" };
const now = new Date("2026-12-28T22:30:00Z");

async function fixture() {
  const store = sqliteStoreFor(freshDb());
  await registerTestProject(store, { name: "demo", kind: "side", key: "APP", remote: "git@github.com:example/demo.git" });
  const make = async (title: string, tag: string, status = "open", priority = 2, projectId: string | null = "demo") => {
    const id = await createItem(store, { type: "task", title, projectId, status, priority });
    await addTags(store, id, [tag]);
    return id;
  };
  const leg = async (id: string | null, status: string, phase: string | null = null, ref = id!, repo = "demo", agentId: string | null = null, trialLeg: "a" | "b" | null = null) => {
    await store.q.insert(store.t.spinoff).values({
      item_id: id, ticket_ref: ref, repo, agent_id: agentId, branch: "fixture", worktree: "",
      status, phase, trial_leg: trialLeg, request_at: now.toISOString(), brief: "", mode: "interactive",
    });
  };
  const current = async (scope: { team?: string; project?: string } = {}) => {
    const view = await focusView(store, identity, now, scope);
    if (view.state !== "current") throw new Error("Expected the current plan");
    return view;
  };
  return { store, make, leg, current };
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
    for (const key of Object.keys(env)) expect(focusIdentity(staff, { ...env, [key]: "" })).toBeNull();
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

  test("ignores held and unassigned plans before selecting a day or revealing stale metadata", async () => {
    const { store, make, current } = await fixture();
    await registerTestProject(store, { name: "held", kind: "side" });
    await store.q.update(store.t.project).set({ status: "paused" }).where(eq(store.t.project.id, "held"));
    await make("Focus for 2026-12-28: Hidden", "day-focus:alex", "open", 2, "held");
    await make("Focus for 2026-12-29: Unassigned", "day-focus:alex", "open", 2, null);
    expect(await focusView(store, identity, now)).toEqual({ ...identity, date: "2026-12-29", state: "missing" });
    await make("Focus for 2026-12-27: Prior", "day-focus:alex");
    expect(await focusView(store, identity, now)).toMatchObject({ state: "stale", previousDate: "2026-12-27" });
    await make("Focus for 2026-12-29: Visible", "day-focus:alex");
    const hidden = await make("Focus for 2026-12-29: Hidden", "day-focus:alex", "open", 2, "held");
    await store.q.update(store.t.item).set({ created_at: "2026-12-29T01:00:00Z" }).where(eq(store.t.item.id, hidden));
    const waiting = await make("Waiting", "focus:alex");
    await addLink(store, hidden, "blocks", waiting);
    const view = await current();
    expect(view.plan.goal).toBe("Visible");
    expect(view.rows).toMatchObject([{ id: waiting, dependencies: [] }]);
    expect(JSON.stringify(view)).not.toContain("Hidden");
  });

  test("keeps Queue bands and ranks even when Today ranks disagree", async () => {
    const { store, make, current } = await fixture();
    await make("Focus for 2026-12-29: Order", "day-focus:alex");
    const second = await make("Research", "focus:alex");
    await addTags(store, second, ["spike", "for-owner"]);
    const first = await make("Waiting", "focus:alex", "blocked");
    const urgent = await make("Priority", "focus:alex", "open", 1);
    await store.q.update(store.t.item).set({ queue_rank: 2, today_rank: 1 }).where(eq(store.t.item.id, second));
    await store.q.update(store.t.item).set({ queue_rank: 1 }).where(eq(store.t.item.id, first));
    expect((await current()).rows.map(r => [r.id, r.section, r.priority])).toEqual([
      [urgent, "next", "urgent"], [first, "next", "high"], [second, "next", "high"],
    ]);
  });

  for (const scope of [{ team: "crew" }, { team: "crew", project: "demo" }]) {
    test(`matches ${scope.project ? "project" : "team"} Queue priority changes without narrowing the plan or dependencies`, async () => {
      const { store, make, current } = await fixture();
      await registerTestProject(store, { name: "other", kind: "side", team: "blue" });
      await make("Focus for 2026-12-29: Ship", "day-focus:alex", "open", 2, "other");
      const high = await make("High", "focus:alex");
      const low = await make("Low", "focus:alex", "open", 4);
      const urgent = await make("Urgent", "focus:other", "open", 1, scope.project ? null : "other");
      await addLink(store, low, "blocks", urgent);
      const blocker = await make("Visible predecessor", "focus:alex", "open", 2, "other");
      await addLink(store, blocker, "blocks", high);
      const closed = await make("Other closure", "focus:alex", "done", 2, "other");
      await store.q.update(store.t.item).set({ closed_at: now.toISOString() }).where(eq(store.t.item.id, closed));

      const scoped = await queue.queueView(store, scope);
      const expected = scoped.bands.flatMap(band => band.items.filter(item => item.tags.includes("focus:alex"))
        .map(item => [item.id, band.name]));
      expect(expected.map(([id]) => id)).toEqual(scope.project ? [low, high] : [high, low]);
      const view = await current(scope);
      expect(view.plan.goal).toBe("Ship");
      expect(view.rows.filter(row => row.project === "demo").map(row => [row.id, row.priority])).toEqual(expected);
      expect(view.rows).toHaveLength(2);
      expect(view.rows.find(row => row.id === high)?.dependencies).toMatchObject([{ id: blocker }]);
    });
  }

  test("active legs survive concurrent reviews and later terminal records, once per ticket", async () => {
    const { make, leg, current } = await fixture();
    await make("Focus for 2026-12-29: Build", "day-focus:alex");
    const queued = await make("Queued", "focus:alex");
    await leg(queued, "pending");
    const parallel = await make("Parallel", "focus:alex");
    await leg(parallel, "launched", "pr_ci");
    await leg(parallel, "ready-for-gate", "gating");
    await leg(parallel, "merged");
    const landed = await make("Landed", "focus:alex");
    await leg(landed, "merged");
    const expected = [
      [queued, "active", "Queued"], [parallel, "active", "PR checks"], [landed, "review", "Merged · closure pending"],
    ];
    for (const [phase, status, section, label] of [
      ["reviewing", "launched", "review", "Builder review"],
      ["updating_pr", "launched", "active", "Updating PR"],
      ["gating", "ready-for-gate", "review", "Gate review"],
      ["owner_merge_call", "ready-for-gate", "review", "Owner decision"],
    ] as const) {
      const id = await make(label, "focus:alex");
      await leg(id, status, phase);
      expected.push([id, section, label]);
    }
    const rows = (await current()).rows.map(r => [r.id, r.section, r.label]);
    expect(rows).toHaveLength(expected.length);
    expect(rows).toEqual(expect.arrayContaining(expected));
  });

  test("reads only relevant merged history while retaining legacy and live assignments", async () => {
    const { store, make, leg, current } = await fixture();
    await make("Focus for 2026-12-29: Release", "day-focus:alex");
    const landed = await make("Landed", "focus:alex");
    const legacy = await make("Legacy", "focus:alex");
    const other = await make("Unrelated", "focus:other");
    await leg(landed, "merged");
    await leg(null, "merged", null, legacy, "/checkout/demo");
    await leg(other, "merged");
    await leg(other, "launched", "pr_ci", "live");
    // Observe rows as the driver decodes them, before the projection drops unrelated work.
    const decoded = spyOn(store.t.spinoff.ticket_ref, "mapFromDriverValue");
    try {
      const { rows } = await current();
      expect(decoded).toHaveBeenCalledTimes(3);
      expect(decoded.mock.calls.map(([ref]) => ref)).toEqual(expect.arrayContaining([landed, legacy, "live"]));
      expect(rows.map(row => row.label)).toEqual(["Merged · closure pending", "Merged · closure pending"]);
    } finally {
      decoded.mockRestore();
    }
  });

  test("joins human requests by id or scoped ref without implying owner approval", async () => {
    const { store, make, leg, current } = await fixture();
    await make("Focus for 2026-12-29: Review", "day-focus:alex");
    const byId = await make("By id", "focus:alex");
    const byRef = await make("By ref", "focus:alex");
    const ref = await assignRef(store, byRef, "ALT");
    await registerTestProject(store, { name: "other", kind: "side", key: "ELSE" });
    const other = await make("Other project", "focus:other", "open", 2, "other");
    const untouched = await make("No activity", "focus:alex");
    const collision = await assignRef(store, untouched, "ALT");
    await leg(other, "launched", "pr_ci", collision, "other", "elsewhere");
    await registerAgent(store, { id: "elsewhere", status: "needs-human", ticket: collision, ttlS: 60 });
    await leg(null, "launched", "pr_ci", collision, "other");
    const legacy = await make("Legacy", "focus:alex");
    const old = await assignRef(store, legacy, "OLD");
    await assignRef(store, legacy, "NEW");
    await leg(null, "launched", "reviewing", old.toLowerCase(), "/checkout/demo");
    const remote = await make("Remote", "focus:alex");
    await leg(null, "merged", null, remote, "example/demo");
    await leg(null, "launched", "pr_ci", collision, "different/demo");
    for (const ticket of [byId, ref.toLowerCase(), other]) {
      await registerAgent(store, { id: ticket, status: "needs-human", ticket, ttlS: 60 });
    }
    const rows = (await current()).rows;
    expect(rows.filter(r => r.label === "Human intervention").map(r => r.id).sort()).toEqual([byId, byRef].sort());
    expect(rows.find(r => r.id === untouched)?.section).toBe("next");
    expect(rows.find(r => r.id === legacy)?.label).toBe("Builder review");
    expect(rows.find(r => r.id === remote)?.label).toBe("Merged · closure pending");
    expect(rows).toHaveLength(5);
  });

  test("recognizes a request from trial leg B only with a matching live assignment", async () => {
    const { store, make, leg, current } = await fixture();
    await make("Focus for 2026-12-29: Review", "day-focus:alex");
    const item = await make("Compare", "focus:alex");
    const ref = await assignRef(store, item, "ALT");
    await leg(item, "launched", "reviewing", ref, "demo", "first", "a");
    await leg(item, "launched", "reviewing", ref, "demo", "second", "b");
    const ticket = await legTicketFor(store, "second", ref.toLowerCase());
    expect(ticket).toBe(`${ref.toLowerCase()}-b`);
    await registerAgent(store, { id: "second", status: "needs-human", ticket, ttlS: 60 });
    expect((await current()).rows).toMatchObject([{ id: item, section: "active", label: "Human intervention" }]);

    const other = await make("Unrelated", "focus:other");
    await leg(other, "launched", "reviewing", ref, "demo", "second");
    expect((await current()).rows).toMatchObject([{ id: item, section: "review", label: "Builder review" }]);
    await store.q.update(store.t.spinoff).set({ status: "merged" }).where(eq(store.t.spinoff.agent_id, "second"));
    expect((await current()).rows).toMatchObject([{ id: item, section: "review", label: "Builder review" }]);
  });

  test("keeps review and QA statuses distinct from open work and ignores expired requests", async () => {
    const { store, make, leg, current } = await fixture();
    await make("Focus for 2026-12-29: Release", "day-focus:alex");
    for (const status of ["ready", "merged", "qa_ready", "qa", "qa_rework"]) {
      const id = await createItem(store, { type: "linear_ref", title: status, projectId: "demo", status });
      await addTags(store, id, ["focus:alex"]);
      if (status === "qa_rework") await leg(id, "merged");
    }
    const followUp = await make("Follow-up", "focus:alex", "in_progress");
    await leg(followUp, "merged");
    const idle = await make("Idle", "focus:alex");
    await registerAgent(store, { id: "expired", status: "needs-human", ticket: idle, ttlS: 60 });
    await store.q.update(store.t.agent).set({ heartbeat_at: "2000-01-01T00:00:00Z" }).where(eq(store.t.agent.id, "expired"));
    const { rows } = await current();
    expect(rows.find(r => r.status === "qa_rework")?.label).toBe("QA rework");
    expect(rows.find(r => r.id === followUp)?.section).toBe("active");
    expect(rows.filter(r => r.section === "review").map(r => r.status).sort()).toEqual(["merged", "qa", "qa_ready", "qa_rework", "ready"]);
    expect(rows.filter(r => r.section === "next").map(r => r.id)).toEqual([idle]);
  });

  test("counts a ticket closed after the queue read only as completed", async () => {
    const { store, make, current } = await fixture();
    await make("Focus for 2026-12-29: Release", "day-focus:alex");
    const id = await make("Ship", "focus:alex", "in_progress");
    const snapshot = await queue.queueView(store);
    expect(snapshot.bands.flatMap(band => band.items).some(item => item.id === id)).toBe(true);
    await store.q.update(store.t.item).set({ status: "done", closed_at: now.toISOString() }).where(eq(store.t.item.id, id));
    const read = spyOn(queue, "queueView").mockResolvedValueOnce(snapshot);
    try {
      const { rows } = await current();
      expect(read).toHaveBeenCalledTimes(1);
      expect(rows.map(row => [row.id, row.section, row.label])).toEqual([[id, "done", "00:30"]]);
    } finally {
      read.mockRestore();
    }
  });

  test("assigns exact-tagged work to one section and shows direct open dependencies", async () => {
    const { store, make, leg, current } = await fixture();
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
    await leg(active, "launched", "pr_ci");
    await addLink(store, active, "blocks", next);
    const view = await current();
    expect(view.rows).toHaveLength(4);
    expect(view.rows.find(r => r.id === review)?.label).toBe("Owner review");
    expect(new Map(view.rows.map(({ id, section }) => [id, section]))).toEqual(new Map([
      [next, "next"], [active, "active"], [review, "review"], [closed, "done"],
    ]));
    expect(view.rows.find((row) => row.id === next)).toMatchObject({ label: "Dependency open", dependencies: [{ id: active }] });
    expect(view.rows.find((row) => row.id === active)?.label).toBe("PR checks");
  });
});
