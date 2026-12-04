import { expect, test } from "bun:test";
import { freshDb } from "../../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../cli/src/db/store.ts";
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
