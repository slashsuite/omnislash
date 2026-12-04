// A launch that moved along its model route hands the moves to the stamp; the API writes each one onto the ticket's
// trail, under the caller the server names: the admin's own actor, or a scoped token's user whatever it claims.
import { describe, expect, test } from "bun:test";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { claimSpinoffRow, enqueueSpinoff } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const erin = scopedUser("erin");
const MOVE = { from: "claudeAgent:model-a", to: "claudeAgent:model-b", note: "route builder.medium: claudeAgent:model-a -> claudeAgent:model-b (quota)" };
const SECOND = { from: "claudeAgent:model-b", to: "codex:model-c", note: "route builder.medium: claudeAgent:model-b -> codex:model-c (quota)" };

describe("POST /spinoffs/stamp with route_moves", () => {
  test(
    "each move lands on the ticket's trail with the admin's actor",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const id = await createItem(store, { type: "task", title: "alpha one", projectId: "alpha" });
        const ref = (await getItem(store, id))?.ref ?? id;
        const row = (await enqueueSpinoff(store, { ticketRef: ref, repo: "alpha", branch: "a1", mode: "agent", brief: "alpha work" })).row;
        await claimSpinoffRow(store, row.id);
        const stamp = await call("/spinoffs/stamp", {
          token: ADMIN_TOKEN,
          method: "POST",
          body: { id: row.id, outcome: "launched", worktree: "/nowhere/alpha.a1", route_moves: [MOVE, SECOND], actor: "archie" },
        });
        expect(stamp.status, stamp.text).toBe(200);
        const trail = (await decisionsForItem(store, id)).filter((d) => (d.note ?? "").startsWith("route "));
        expect(trail.map((d) => ({ from: d.from, to: d.to, note: d.note, who: d.who, row: d.spinoff_row }))).toEqual(
          [SECOND, MOVE].map((m) => ({ ...m, who: "archie", row: row.id })),
        );
      });
    },
    BUDGET,
  );

  test(
    "a scoped token's moves are written as its own user, not the actor it names",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const id = await createItem(store, { type: "task", title: "alpha two", projectId: "alpha" });
        const ref = (await getItem(store, id))?.ref ?? id;
        const row = (await enqueueSpinoff(store, { ticketRef: ref, repo: "alpha", branch: "a2", mode: "agent", brief: "alpha work", dispatchedBy: "erin" })).row;
        await claimSpinoffRow(store, row.id);
        const stamp = await call("/spinoffs/stamp", {
          token: erin.bearer,
          method: "POST",
          body: { id: row.id, outcome: "launched", worktree: "/nowhere/alpha.a2", route_moves: [MOVE], actor: "mallory" },
        });
        expect(stamp.status, stamp.text).toBe(200);
        const trail = (await decisionsForItem(store, id)).filter((d) => d.note === MOVE.note);
        expect(trail.map((d) => d.who)).toEqual(["erin"]);
      });
    },
    BUDGET,
  );

  test(
    "a malformed move is refused and nothing reaches the trail",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const id = await createItem(store, { type: "task", title: "alpha three", projectId: "alpha" });
        const ref = (await getItem(store, id))?.ref ?? id;
        const row = (await enqueueSpinoff(store, { ticketRef: ref, repo: "alpha", branch: "a3", mode: "agent", brief: "alpha work" })).row;
        await claimSpinoffRow(store, row.id);
        const stamp = await call("/spinoffs/stamp", { token: ADMIN_TOKEN, method: "POST", body: { id: row.id, outcome: "launched", route_moves: [{ from: "x" }] } });
        expect(stamp.status, stamp.text).toBe(400);
        expect((await decisionsForItem(store, id)).filter((d) => (d.note ?? "").startsWith("route "))).toEqual([]);
      });
    },
    BUDGET,
  );
});
