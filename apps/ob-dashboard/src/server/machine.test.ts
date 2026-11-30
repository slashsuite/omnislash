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
