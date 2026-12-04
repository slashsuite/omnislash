// Every spinoff write over the API records who acted on the ticket's Decisions trail. A scoped token's write is
// recorded as the token's user whatever `actor` the body sends; the admin token with no actor records "human".
import { describe, expect, test } from "bun:test";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { enqueueSpinoff } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi, type Call } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const alice = scopedUser("alice");
const EVENTS = ["stamp", "handoff", "sendback", "resume", "land"];

/** Stamp, hand off, send back and undo it, send back, hand off, resume, hand off, land: each over the API with `token` and `actor`. */
async function walk(call: Call, id: number, token: string, actor: string | undefined): Promise<void> {
  const send = async (op: string, body: Record<string, unknown>) => {
    const res = await call(`/spinoffs/${op}`, { token, method: "POST", body: { id, ...body, ...(actor === undefined ? {} : { actor }) } });
    expect(res.status, `${op}: ${res.text}`).toBe(200);
    return res;
  };
  const claim = await call("/spinoffs/claim", { token, method: "POST", body: { id, holder: "drain" } });
  expect(claim.body?.claimed, claim.text).toBeTruthy();
  await send("stamp", { outcome: "launched", worktree: "/nowhere/alpha.worktree" });
  await send("ready", { note: "first handoff" });
  await send("sendback", { note: "fix the test", over_usage: "a long review" });
  await send("sendback", { restore: true, over_usage: "a long review" });
  await send("sendback", { note: "fix the test" });
  await send("ready", { note: "second handoff" });
  await send("resume", { note: "the rest of the ticket" });
  await send("ready", { note: "third handoff" });
  expect((await send("land", {})).body.landed).toBe(true);
}

async function trail(store: Parameters<typeof decisionsForItem>[0], itemId: string) {
  const all = await decisionsForItem(store, itemId);
  return {
    moves: all.filter((d) => d.event !== null && EVENTS.includes(d.event)),
    overUsage: all.filter((d) => d.to === "over-usage" || d.from === "over-usage"),
  };
}

describe("spinoff writes record who acted", () => {
  test(
    "a scoped token for alice sending actor mallory is recorded as alice on every move",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        const itemId = await createItem(store, { type: "task", title: "alpha work", projectId: "alpha" });
        const ref = (await getItem(store, itemId))?.ref ?? itemId;
        // A scoped token stamps only the rows its own user dispatched.
        const { row } = await enqueueSpinoff(store, { ticketRef: ref, repo: "alpha", branch: "alpha-work", mode: "agent", brief: "alpha work", dispatchedBy: "alice" });
        await walk(call, row.id, alice.bearer, "mallory");
        const { moves, overUsage } = await trail(store, itemId);
        expect(new Set(moves.map((d) => d.event))).toEqual(new Set(EVENTS));
        expect(moves.map((d) => d.who)).toEqual(moves.map(() => "alice"));
        expect(overUsage.map((d) => d.who)).toEqual(["alice", "alice"]);
      });
    },
    BUDGET,
  );

  test(
    "the admin token with no actor is recorded as human, as before",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        const itemId = await createItem(store, { type: "task", title: "alpha work", projectId: "alpha" });
        const ref = (await getItem(store, itemId))?.ref ?? itemId;
        const { row } = await enqueueSpinoff(store, { ticketRef: ref, repo: "alpha", branch: "alpha-work", mode: "agent", brief: "alpha work" });
        await walk(call, row.id, ADMIN_TOKEN, undefined);
        const { moves, overUsage } = await trail(store, itemId);
        expect(new Set(moves.map((d) => d.event))).toEqual(new Set(EVENTS));
        expect(moves.map((d) => d.who)).toEqual(moves.map(() => "human"));
        expect(overUsage.map((d) => d.who)).toEqual(["human", "human"]);
      });
    },
    BUDGET,
  );
});
