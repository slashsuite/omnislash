// A project that is moving to another server refuses writes over the API, the admin token's included, with
// 409 project_moving naming the move. Another project's writes and every read still answer.
import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { ADMIN_TOKEN, withScopedApi } from "./scoped-api-harness.ts";

test("an admin write to a moving project is 409 project_moving; beta writes and alpha reads still answer", async () => {
  await withScopedApi([], async ({ store, call }) => {
    const before = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "before the move", project: "alpha" } });
    expect(before.status).toBe(201);
    const t = store.t.project;
    await store.q.update(t).set({ status: "moving" }).where(eq(t.id, "alpha"));

    const refused = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "during the move", project: "alpha" } });
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("project_moving");
    expect(refused.text).toContain("alpha is moving to the team server; writes are paused");

    const edit = await call(`/items/${before.body.id}/edit`, { token: ADMIN_TOKEN, method: "POST", body: { title: "renamed" } });
    expect(edit.status).toBe(409);

    const beta = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "beta keeps working", project: "beta" } });
    expect(beta.status).toBe(201);

    const read = await call("/items?project=alpha", { token: ADMIN_TOKEN });
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain("before the move");
  });
}, 60_000);

test("deleting its item, superseding its decision, or renaming or rekeying it is refused; setting its status is not", async () => {
  await withScopedApi([], async ({ store, call }) => {
    const item = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "stays put", project: "alpha" } });
    const oldCall = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "decision", title: "old call", project: "alpha" } });
    const newCall = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "decision", title: "new call", project: "alpha" } });
    const t = store.t.project;
    await store.q.update(t).set({ status: "moving" }).where(eq(t.id, "alpha"));

    const writes = [
      call(`/items/${item.body.id}`, { token: ADMIN_TOKEN, method: "DELETE" }),
      call("/decisions/supersede", { token: ADMIN_TOKEN, method: "POST", body: { new_id: newCall.body.id, old_id: oldCall.body.id } }),
      call("/projects/alpha/rename", { token: ADMIN_TOKEN, method: "POST", body: { name: "gamma" } }),
      call("/projects/alpha/edit", { token: ADMIN_TOKEN, method: "POST", body: { key: "GAM" } }),
      call("/projects/alpha", { token: ADMIN_TOKEN, method: "DELETE" }),
    ];
    for (const res of await Promise.all(writes)) {
      expect(res.status).toBe(409);
      expect(res.text).toContain("project_moving");
    }

    const back = await call("/projects/alpha/edit", { token: ADMIN_TOKEN, method: "POST", body: { status: "active" } });
    expect(back.status).toBe(200);
    const after = await call(`/items/${item.body.id}`, { token: ADMIN_TOKEN, method: "DELETE" });
    expect(after.status).toBe(200);
  });
}, 60_000);

test("roadmap members, journal entries, docs, today ranks, team schedules, overnight runs, the good-night decision and a GitHub sync are refused for a moving project; its team's jobs wait", async () => {
  await withScopedApi([], async ({ store, call }) => {
    await store.q.insert(store.t.team).values({ name: "crew", created_at: "2026-12-01T10:00:00Z" });
    const p = store.t.project;
    await store.q.update(p).set({ team_name: "crew" }).where(eq(p.id, "alpha"));
    const item = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "moves", project: "alpha" } });
    const roadmap = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "roadmap", title: "beta plan", project: "beta" } });
    const job = await call("/schedules", {
      token: ADMIN_TOKEN,
      method: "POST",
      body: { name: "nudge", schedule_kind: "interval", schedule_expr: "1h", target_kind: "role", team: "crew", role: "sentinel", prompt: "check in" },
    });
    expect(job.status).toBe(201);
    await store.q.update(store.t.item).set({ today_rank: 1 }).where(eq(store.t.item.id, item.body.id));
    await store.q.update(p).set({ status: "moving" }).where(eq(p.id, "alpha"));

    const writes = {
      member: call(`/roadmaps/${roadmap.body.id}/members`, { token: ADMIN_TOKEN, method: "POST", body: { item_id: item.body.id } }),
      log: call("/log", { token: ADMIN_TOKEN, method: "POST", body: { type: "comment", text: "during the move", item: item.body.id } }),
      doc: call("/docs", { token: ADMIN_TOKEN, method: "POST", body: { title: "a doc", project: " alpha ", body: "text" } }),
      today: call("/today", { token: ADMIN_TOKEN, method: "POST", body: { id: item.body.id } }),
      clearToday: call("/today", { token: ADMIN_TOKEN, method: "POST", body: { id: null, clear: true } }),
      schedule: call("/schedules", {
        token: ADMIN_TOKEN,
        method: "POST",
        body: { name: "another", schedule_kind: "interval", schedule_expr: "1h", target_kind: "role", team: "crew", role: "sentinel", prompt: "again" },
      }),
      pause: call("/schedules/nudge", { token: ADMIN_TOKEN, method: "POST", body: { enabled: false } }),
      run: call("/schedules/nudge/run", { token: ADMIN_TOKEN, method: "POST" }),
      overnightStart: call("/overnight/start", { token: ADMIN_TOKEN, method: "POST", body: { project: "alpha", date: "2026-12-01" } }),
      overnightDecide: call("/overnight/decide", { token: ADMIN_TOKEN, method: "POST", body: { title: "t", what: "w", why: "y", project: "alpha" } }),
      overnightSummary: call("/overnight/summary", { token: ADMIN_TOKEN, method: "POST", body: { project: "alpha", section: "Shipped", line: "x" } }),
      overnightBackfill: call("/overnight/backfill", { token: ADMIN_TOKEN, method: "POST", body: { project: "alpha" } }),
      backfillAll: call("/overnight/backfill", { token: ADMIN_TOKEN, method: "POST", body: {} }),
      nightEnd: call("/night/end", { token: ADMIN_TOKEN, method: "POST", body: { why: "urgent", project: "alpha" } }),
      sync: call("/sync", { token: ADMIN_TOKEN, method: "POST", body: {} }),
    };
    for (const [name, res] of Object.entries(writes)) {
      expect({ name, status: (await res).status }).toEqual({ name, status: 409 });
      expect((await res).text).toContain("project_moving");
    }

    const j = store.t.scheduledJob;
    await store.q.update(j).set({ next_run_at: "2026-01-01T00:00:00.000Z" }).where(eq(j.name, "nudge"));
    const tick = await call("/schedules/tick", { token: ADMIN_TOKEN, method: "POST", body: { host: "box" } });
    expect(tick.status).toBe(200);
    expect(tick.body.fired).toEqual([]);
    expect(tick.body.deferred.map((d: { name: string; reason?: string }) => [d.name, d.reason])).toEqual([["nudge", "moving"]]);

    const beta = await call("/log", { token: ADMIN_TOKEN, method: "POST", body: { type: "comment", text: "beta goes on", item: roadmap.body.id } });
    expect(beta.status).toBe(201);
    const dryRun = await call("/overnight/backfill", { token: ADMIN_TOKEN, method: "POST", body: { dry_run: true } });
    expect(dryRun.status).toBe(200);
    const betaNight = await call("/overnight/start", { token: ADMIN_TOKEN, method: "POST", body: { project: "beta", date: "2026-12-01" } });
    expect(betaNight.status).toBe(200);
  });
}, 60_000);
