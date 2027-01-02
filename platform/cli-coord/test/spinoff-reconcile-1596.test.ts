











import { describe, expect, test } from "bun:test";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { listAgents, registerAgent } from "../src/agent.ts";
import {
  enqueueSpinoff,
  listSpinoffs,
  localSpinoffSteps,
  reconcileSpinoffs,
  READY_FOR_GATE,
} from "../src/commands/spinoff.ts";

/** A handed-off row with a live agent, as `ob spinoff handoff` leaves it. */
async function seedHandedOff(db: ReturnType<typeof freshDb>, ticket: string): Promise<number> {
  const { row } = await enqueueSpinoff(db, {
    ticketRef: ticket,
    repo: "/r/hackcove",
    branch: ticket,
    mode: "interactive",
    brief: "a theme",
  });
  db.query("UPDATE spinoff SET status = ?, agent_id = ?, base_sha = 'base0' WHERE id = ?").run(READY_FOR_GATE, ticket, row.id);
  await registerAgent(db, { id: ticket, ticket, branch: ticket, status: "readying", ttlS: 900 });
  return row.id;
}

/** Every git signal OFF: the branch was squashed, so it is not merged and has no commits main lacks. */
const reconcile = (db: ReturnType<typeof freshDb>, commits: Array<{ sha: string; subject: string; body: string }> = []) =>
  reconcileSpinoffs(db, () => false, undefined, () => 0, "", localSpinoffSteps(db), () => commits);

describe("reconcile lands a handed-off row once its ticket is done (1596)", () => {
  test("713's shape: handed-off, squash on main, ticket closed → landed, agent freed", async () => {
    const db = freshDb();
    const done = await createItem(db, { type: "task", title: "acme-shop-paper", status: "done" });
    await seedHandedOff(db, done);
    const rec = await reconcile(db);

    expect(rec.merged).toEqual(["OB-1"]);
    expect((await listSpinoffs(db, "merged")).map((r) => r.ticket_ref)).toEqual(["OB-1"]);
    expect(await listSpinoffs(db, READY_FOR_GATE)).toEqual([]);
    expect((await listAgents(db)).map((a) => a.id)).not.toContain(done);
  });

  test("640's shape: handed-off, ticket still open → left alone", async () => {
    const db = freshDb();
    const open = await createItem(db, { type: "task", title: "acme-shop", status: "open" });
    await seedHandedOff(db, open);
    const rec = await reconcile(db);
    expect(rec.merged).toEqual([]);
    expect((await listSpinoffs(db, READY_FOR_GATE)).map((r) => r.ticket_ref)).toEqual(["OB-1"]);
  });

  test("a landing commit naming an OPEN ticket still does not retire a handed-off row", async () => {
    const db = freshDb();
    const open = await createItem(db, { type: "task", title: "squashed, not closed yet", status: "open" });
    await seedHandedOff(db, open);
    const rec = await reconcile(db, [{ sha: "abc", subject: `feat(ob ${open}): the build`, body: "" }]);
    expect(rec.merged).toEqual([]);
    expect((await listSpinoffs(db, READY_FOR_GATE)).map((r) => r.ticket_ref)).toEqual(["OB-1"]);
  });
});
