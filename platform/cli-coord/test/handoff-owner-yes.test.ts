// A needs-human build is handed off only with the owner's yes, `ob spinoff handoff --owner-yes`. Fresh SQLite file per
// test, git and gh faked over the `sh` seam; no network.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import { spinoffReady } from "../../../apps/cli/src/api/handlers.ts";
import { getAgent, registerAgent } from "../src/agent.ts";
import { acquireLease } from "../src/lease.ts";
import { enqueueSpinoff, getSpinoffRow, markSpinoffReady, markSpinoffSentBack, recordSpinoffVerdict, restoreSentBackRow } from "../src/commands/spinoff.ts";
import { sendBackSpinoff } from "../src/spinoff-sendback.ts";
import { __setSh } from "./sh-no-pr.ts";

const YES = "the owner's yes was given for this handoff (--owner-yes)";
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

/** A launched row with a live builder, its verdict recorded unless `verdict` is null; git's last commit reads `state`. */
async function seed(opts: { repo?: string; verdict?: "needs-human" | null; state?: string; tags?: string[] } = {}) {
  const dbPath = freshDbPath();
  const wt = mkdtempSync(join(tmpdir(), "ob-owner-yes-"));
  const db = openDb(dbPath, { create: true });
  restores.push(() => {
    db.close();
    rmSync(wt, { recursive: true, force: true });
  });
  restores.push(__setSh((cmd) => ({ ok: true, err: "", out: cmd.includes("--format=%B") ? (opts.state ?? "") : "" })));
  const itemId = await createItem(db, { type: "task", title: "Pick the wording", tags: opts.tags ?? [] });
  const { row } = await enqueueSpinoff(db, { ticketRef: itemId, repo: opts.repo ?? "/r/omnislash", branch: "app-12", mode: "interactive", brief: "b", worktree: wt });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = 'app-12', worktree = ?, item_id = ? WHERE id = ?").run(wt, itemId, row.id);
  await registerAgent(db, { id: "app-12", ticket: itemId, branch: "app-12", worktree: wt, status: "working", note: "gate green", ttlS: 900 });
  await acquireLease(db, `ticket:${itemId}`, "app-12", 900);
  if (opts.verdict !== null) await recordSpinoffVerdict(db, (await getSpinoffRow(db, row.id))!, { verdict: "needs-human", reason: "is the wording right?" });
  const read = async () => (await getSpinoffRow(db, row.id))!;
  const notes = async () => (await decisionsForItem(db, itemId)).map((d) => d.note);
  const leases = () => db.query("SELECT resource, holder FROM lease ORDER BY resource").all();
  return { db, dbPath, id: row.id, itemId, read, notes, leases };
}

describe("ob spinoff handoff on a needs-human build", () => {
  test("without --owner-yes it is refused, and the row, the leases and the builder's note are untouched", async () => {
    const s = await seed();
    const before = [await s.read(), s.leases(), (await getAgent(s.db, "app-12"))!.note, await s.notes()];
    expect(s.leases().length).toBeGreaterThan(0);
    const r = await runCli(s.dbPath, ["spinoff", "handoff", s.itemId]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--owner-yes");
    expect(r.err).toContain("only the owner's yes");
    expect([await s.read(), s.leases(), (await getAgent(s.db, "app-12"))!.note, await s.notes()]).toEqual(before);
  });

  test("with --owner-yes it hands off and the trail records the yes; a repeat needs no flag and records nothing more", async () => {
    const s = await seed();
    expect((await runCli(s.dbPath, ["spinoff", "handoff", s.itemId, "--owner-yes"])).code).toBe(0);
    expect((await s.read()).status).toBe("ready-for-gate");
    expect(await s.notes()).toContain(YES);
    const repeat = await runCli(s.dbPath, ["spinoff", "handoff", s.itemId]);
    expect(repeat.code).toBe(0);
    expect((await s.notes()).filter((n) => n === YES)).toHaveLength(1);
  });

  test("omnibus: the State: line in git is the verdict, refused without the flag and accepted with it", async () => {
    const s = await seed({ repo: "/r/omnibus", verdict: null, state: "feat(cli): x\n\nState: needs-human\n" });
    const refused = await runCli(s.dbPath, ["spinoff", "handoff", s.itemId]);
    expect([refused.code, (await s.read()).status]).toEqual([1, "launched"]);
    expect(refused.err).toContain("--owner-yes");
    expect((await runCli(s.dbPath, ["spinoff", "handoff", s.itemId, "--owner-yes"])).code).toBe(0);
    expect((await s.read()).status).toBe("ready-for-gate");
  });

  test("a spike does not ask for it", async () => {
    const s = await seed({ tags: ["spike"] });
    const r = await runCli(s.dbPath, ["spinoff", "handoff", s.itemId, "--note", "claims-review: 0 cut, 0 open"]);
    expect([r.code, r.err.includes("--owner-yes")]).toEqual([0, false]);
    expect((await s.read()).status).toBe("launched");
  });
});

describe("the host's check on the recorded verdict", () => {
  test("a verdict recorded after the caller read the row still refuses", async () => {
    const s = await seed({ verdict: null });
    const stale = await s.read();
    await recordSpinoffVerdict(s.db, stale, { verdict: "needs-human" });
    await expect(markSpinoffReady(s.db, stale)).rejects.toThrow("--owner-yes");
  });

  test("the API route is a 409 without owner_yes, and hands off with it", async () => {
    const s = await seed();
    await expect(spinoffReady(asStore(s.db), { id: s.id })).rejects.toMatchObject({ status: 409 });
    expect((await s.read()).status).toBe("launched");
    expect((await spinoffReady(asStore(s.db), { id: s.id, owner_yes: true })).row.status).toBe("ready-for-gate");
    expect(await s.notes()).toContain(YES);
  });

  test("an undone send-back puts the row back with no new yes", async () => {
    const s = await seed();
    await markSpinoffReady(s.db, await s.read(), {}, null, null, "given");
    const before = await s.read();
    await markSpinoffSentBack(s.db, before, { note: "fix it" });
    await restoreSentBackRow(s.db, s.id, {}, before);
    expect([(await s.read()).status, (await s.read()).verdict]).toEqual(["ready-for-gate", "needs-human"]);
    expect((await s.notes()).filter((n) => n === YES)).toHaveLength(1);
  });

  test("a send-back that cannot be undone prints the restore command with the flag, for a needs-human build only", async () => {
    const s = await seed();
    const row = { ...(await s.read()), status: "ready-for-gate", launcher: "t3", t3_thread_id: "t-1" };
    const fail = async () => {
      throw new Error("down");
    };
    const sendBack = (state: string) => sendBackSpinoff(row, { flip: async () => {}, restore: fail, send: fail, headSha: () => null, state: () => state }, "fix it");
    await expect(sendBack("State: needs-human")).rejects.toThrow("--no-note --owner-yes' to restore it");
    await expect(sendBack("State: landable")).rejects.toThrow("--no-note' to restore it");
  });
});
