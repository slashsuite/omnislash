import { expect, test } from "bun:test";
import { eq } from "../../../cli/src/db/orm.ts";
import { freshDb, registerTestProject } from "../../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../cli/src/db/store.ts";
import { createItem } from "../../../cli/src/items.ts";
import { addTeam, OTHER_GROUP } from "../../../cli/src/team.ts";
import { snapshotFrom } from "../../../cli/src/realtime.ts";
import { provideStore } from "../../provided-store.ts";
import { machineStamp } from "../lib/machine.ts";
import { machineView } from "./machine-view.ts";

// OS-317: the Machine page compares the server's stamp with the one it computes from the realtime snapshot, which
// carries only the in-flight spinoff rows (OS-316). A server stamp over every row never matches, so each page load
// would run an extra router.invalidate().
test("the server stamp equals machineStamp over the realtime snapshot's spinoffs (OS-317)", async () => {
  const db = freshDb();
  const insert = (ref: string, status: string, phase: string | null = null) =>
    db
      .query(`INSERT INTO spinoff(ticket_ref,repo,branch,worktree,mode,brief,status,request_at,phase) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(ref, "r", ref.toLowerCase(), "", "agent", "brief", status, "t", phase);
  insert("OS-1", "merged");
  insert("OS-2", "failed");
  insert("OS-3", "launched", "reviewing");
  insert("OS-4", "ready-for-gate");
  const store = sqliteStoreFor(db);
  provideStore(async () => store);

  const snap = await snapshotFrom(store, async () => []);
  expect(snap.spinoffs.map((s) => s.ticket_ref).sort()).toEqual(["OS-3", "OS-4"]);
  const view = await machineView();
  expect(view.stamp).toBe(machineStamp(snap.spinoffs, snap.agents, snap.itemsStamp, snap.decisionsStamp));
});

test("the planning rows and their count hold only work items: a learning, a job application and a decision stay out", async () => {
  const db = freshDb();
  const add = (id: string, type: string, status: string) =>
    db
      .query(`INSERT INTO item(id,type,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?)`)
      .run(id, type, `${type} item`, status, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  add("t1", "task", "open");
  add("l1", "learning", "todo");
  add("h1", "hunt_application", "applied");
  add("d1", "decision", "draft");
  provideStore(async () => sqliteStoreFor(db));

  const view = await machineView();
  const planning = view.rows.filter((r) => r.id === null);
  expect(planning.map((r) => r.itemId)).toEqual(["t1"]);
});

test("machineView filters in-flight spinoffs and open tickets by team, All teams, and Other", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  await addTeam(store, { name: "slash", icon: "⚔️", display_name: "Slash" });
  await addTeam(store, { name: "personal", icon: "🏠", display_name: "Personal" });
  await registerTestProject(store, { name: "omnislash", kind: "side", team: "slash", remote: "git@github.com:slashsuite/omnislash.git" });
  await registerTestProject(store, { name: "budget", kind: "side", team: "personal", remote: "https://github.com/acme/budget.git" });
  await registerTestProject(store, { name: "orphan", kind: "side" });
  await store.q.update(store.t.project).set({ team_name: null }).where(eq(store.t.project.id, "orphan"));

  const slashFly = await createItem(store, { type: "task", title: "slash flying", projectId: "omnislash", priority: 2 });
  const slashPlan = await createItem(store, { type: "task", title: "slash plan", projectId: "omnislash", priority: 2 });
  const repoFallbackFly = await createItem(store, { type: "task", title: "repo fallback flying", priority: 2 });
  const personalPlan = await createItem(store, { type: "task", title: "personal plan", projectId: "budget", priority: 2 });
  const orphanPlan = await createItem(store, { type: "task", title: "orphan plan", projectId: "orphan", priority: 2 });

  const addSpinoff = (ref: string, itemId: string, repo: string) =>
    db
      .query(`INSERT INTO spinoff(ticket_ref,item_id,repo,branch,worktree,mode,brief,status,request_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(ref, itemId, repo, ref.toLowerCase(), "", "interactive", "brief", "launched", "2026-12-01T00:00:00.000Z");

  addSpinoff("APP-1", slashFly, "other-repo");
  addSpinoff("APP-2", repoFallbackFly, "slashsuite/omnislash");
  provideStore(async () => store);

  const all = await machineView();
  expect(all.rows.map((r) => r.title).sort()).toEqual([
    "orphan plan",
    "personal plan",
    "repo fallback flying",
    "slash flying",
    "slash plan",
  ]);

  const slash = await machineView({ team: "slash" });
  expect(slash.rows.map((r) => r.title).sort()).toEqual(["repo fallback flying", "slash flying", "slash plan"]);

  const personal = await machineView({ team: "personal" });
  expect(personal.rows.map((r) => r.title)).toEqual(["personal plan"]);

  const other = await machineView({ team: OTHER_GROUP });
  expect(other.rows.map((r) => r.title)).toEqual(["orphan plan"]);

  expect(personalPlan).toBeTruthy();
  expect(orphanPlan).toBeTruthy();
  expect(slashPlan).toBeTruthy();
});
