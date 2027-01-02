
























import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { addTags, createItem } from "../../../apps/cli/src/items.ts";
import { registerAgent } from "../../cli-coord/src/agent.ts";
import {
  __setSh,
  drainSpinoffs,
  enqueueSpinoff,
  listSpinoffs,
  renderSpinoffShow,
  resolveRepoFor,
  rowLauncherNameFor,
  rowRepoPathFor,
  selectLauncherNameFor,
  spinoffTicketTagsFor,
} from "../../cli-coord/src/commands/spinoff.ts";

const PG_BUDGET = spawnBudget(3);

const dirs: string[] = [];
const restores: Array<() => void> = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** What each engine's pass writes into instead of a real agent or a real git call. */
interface Captured {
  t3: FakeT3Install;
}

/** Where each fake T3 launch was bound, and whether it carried the row's brief (1589: t3 is the only launcher). */
function launchedInto(captured: Captured, briefs: readonly string[]): Array<{ worktree: string | null; brief: string | null }> {
  return captured.t3.launches.map((l) => {
    const ws = l.workspaceStrategy;
    return {
      worktree: ws && "worktreePath" in ws ? ws.worktreePath : null,
      brief: briefs.find((b) => (l.message ?? "").includes(b)) ?? null,
    };
  });
}

/** The machine-shaped facts a drain reads: a checkout and its worktrees. */
interface Machine {
  repo: string;
  worktrees: Record<string, string>;
}

/**
 * One realistic pass over everything `ob spinoff` reads that is not a queue row, ending in a real drain.
 * Returns plain JSON-able values so a mismatch between the engines reads as a diff.
 */
async function exercise(store: Store, machine: Machine, captured: Captured): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};


  await setConfig(store, "spinoff_launcher", "t3");
  await setConfig(store, "spinoff_launcher_by_repo", JSON.stringify({ acme: "t3", broken: "nonsense" }));
  await setConfig(store, "repo_checkouts", JSON.stringify({ "owner/acme": machine.repo }));


  out.launcherGlobal = await selectLauncherNameFor(store);
  out.launcherByRepo = await selectLauncherNameFor(store, machine.repo);
  out.launcherByRepoSlug = await selectLauncherNameFor(store, "owner/acme");
  out.launcherUnknownEntry = await selectLauncherNameFor(store, "/dev/broken");
  out.launcherRowWins = await rowLauncherNameFor(store, { repo: machine.repo, launcher: "t3" });
  out.launcherRowGarbageFallsBack = await rowLauncherNameFor(store, { repo: machine.repo, launcher: "warp" });


  out.resolveBySlug = await resolveRepoFor(store, "owner/acme");
  out.resolveByPath = await resolveRepoFor(store, machine.repo);
  out.rowRepoAbsolute = await rowRepoPathFor(store, machine.repo);
  out.rowRepoSlug = await rowRepoPathFor(store, "owner/acme");


  out.rowRepoUnresolvable = await rowRepoPathFor(store, "no-such-repo-anywhere");


  const plainItem = await createItem(store, { title: "port the spinoff command", type: "task" });
  await addTags(store, plainItem, ["postgres", "cutover"]);
  const taggedItem = await createItem(store, { title: "another piece of work", type: "task" });
  await addTags(store, taggedItem, ["dashboard", "cutover"]);
  out.itemIds = [plainItem, taggedItem];
  out.tagsPlain = await spinoffTicketTagsFor(store, plainItem);
  out.tagsTargeting = await spinoffTicketTagsFor(store, taggedItem);
  out.tagsUnknownRef = await spinoffTicketTagsFor(store, "no-such-item");




  const first = await enqueueSpinoff(store, {
    ticketRef: "337",
    repo: machine.repo,
    branch: "build-337a",
    worktree: machine.worktrees["build-337a"]!,
    mode: "agent",
    brief: "the first pending row",
    launcher: "t3",
  });
  const second = await enqueueSpinoff(store, {
    ticketRef: "338",
    repo: machine.repo,
    branch: "build-338a",
    worktree: machine.worktrees["build-338a"]!,
    mode: "agent",
    brief: "the second pending row",
    launcher: "t3",
  });
  out.queuedIds = [first.row.id, second.row.id];

  out.pendingOrder = (await listSpinoffs(store, "pending")).map((r) => r.ticket_ref);

  const drained = await drainSpinoffs(store);
  out.drained = {
    launched: drained.launched,
    failed: drained.failed,
    blocked: drained.blocked,
    not_ready: drained.not_ready,
    reclaimed: drained.reclaimed,
    db_failures: drained.db_failures,
    remote_error: drained.remote_error,
    remaining_pending: drained.remaining_pending,
    active: drained.active,
  };
  out.drainedActiveType = typeof drained.active;
  out.spawned = launchedInto(captured, ["the first pending row", "the second pending row"]);
  out.rowsAfterDrain = (await listSpinoffs(store)).map((r) => [r.ticket_ref, r.status, r.launcher, r.base_sha]);


  const again = await drainSpinoffs(store);
  out.secondDrain = { launched: again.launched, remaining_pending: again.remaining_pending, active: again.active };
  out.spawnedAll = launchedInto(captured, []).map((l) => l.worktree);


  await registerAgent(store, { id: "architect-acme", status: "planning", ttlS: 900 });
  const fourth = await drainSpinoffs(store);
  out.architectNotCounted = fourth.active;




  const scored = await enqueueSpinoff(store, {
    ticketRef: "339",
    repo: machine.repo,
    branch: "build-339a",
    worktree: machine.worktrees["build-339a"]!,
    mode: "agent",
    brief: "a scored row",
    launcher: "t3",
    complexity: 3,
  });
  await store.q.update(store.t.spinoff).set({ complexity: null, tier: "complex" }).where(eq(store.t.spinoff.id, second.row.id));
  const byRef = new Map((await listSpinoffs(store)).map((r) => [r.ticket_ref, r]));
  out.complexityStored = ["337", "338", "339"].map((ref) => [ref, byRef.get(ref)!.complexity ?? null, byRef.get(ref)!.tier ?? null]);
  out.complexityType = typeof byRef.get("339")!.complexity;
  out.scoredId = scored.row.id;
  out.showRated = ["337", "338", "339"].map((ref) => renderSpinoffShow(byRef.get(ref)!, false).split("\n").find((l) => l.includes("rated:"))!.trim());

  return out;
}

describe("ob spinoff agrees across the two engines (337 pass 5)", () => {
  test(
    "the launcher routing, the probe, the slug lookup, the tags and a whole drain are identical on Postgres and on SQLite",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = tempDir("ob337-spinoff-");
      const repo = join(dir, "acme");
      mkdirSync(join(repo, ".git"), { recursive: true });
      const worktrees: Record<string, string> = {};
      for (const branch of ["build-337a", "build-338a", "build-339a", "build-93"]) {
        const path = join(dir, `acme.${branch}`);
        mkdirSync(path, { recursive: true });
        worktrees[branch] = path;
      }


      const machine: Machine = { repo, worktrees };

      const captured: Captured = { t3: installFakeT3([repo]) };
      restores.push(captured.t3.restore);
      const resetT3 = (): void => {
        captured.t3.launches.length = 0;
        captured.t3.threads.length = 0;
      };
      restores.push(
        __setSh((cmd) => {
          if (cmd[0] === "ps") return { ok: true, err: "", out: `${process.pid} /bin/ob\n` };
          if (cmd.includes("merge-base")) return { ok: true, err: "", out: "base0000\n" };
          if (cmd.includes("worktree")) return { ok: true, err: "", out: "" };
          return { ok: true, err: "", out: "" };
        }),
      );

      const previousCreate = process.env.OMNISLASH_DB_CREATE;
      process.env.OMNISLASH_DB_CREATE = "1";
      let pg: Store | undefined;
      let sqlite: Store | undefined;
      try {
        pg = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        sqlite = await openStore({ kind: "sqlite", path: join(dir, "omnislash.sqlite"), create: true });
        expect(pg.kind).toBe("postgres");
        expect(pg.sqlite).toBeNull();

        resetT3();
        const fromPg = await exercise(pg, machine, captured);
        resetT3();
        const fromSqlite = await exercise(sqlite, machine, captured);


        for (const key of Object.keys(fromSqlite)) {
          expect({ [key]: fromPg[key] }).toEqual({ [key]: fromSqlite[key] });
        }


        expect(fromSqlite.launcherGlobal).toBe("t3");
        expect(fromSqlite.launcherByRepo).toBe("t3");
        expect(fromSqlite.launcherByRepoSlug).toBe("t3");
        expect(fromSqlite.launcherUnknownEntry).toBe("t3");
        expect(fromSqlite.launcherRowWins).toBe("t3");
        expect(fromSqlite.launcherRowGarbageFallsBack).toBe("t3");
        expect(fromSqlite.resolveBySlug).toBe(repo);
        expect(fromSqlite.rowRepoSlug).toBe(repo);
        expect(fromSqlite.rowRepoUnresolvable).toBe("no-such-repo-anywhere");
        expect(fromSqlite.tagsPlain).toEqual(["cutover", "postgres"]);
        expect(fromSqlite.tagsTargeting).toEqual(["cutover", "dashboard"]);
        expect(fromSqlite.tagsUnknownRef).toEqual([]);
        expect(fromSqlite.pendingOrder).toEqual(["338", "337"]);
        expect(fromSqlite.drained).toEqual({
          launched: ["337", "338"],
          failed: [],
          blocked: [],
          not_ready: [],
          reclaimed: [],
          db_failures: [],
          remote_error: null,
          remaining_pending: 0,
          active: 2,
        });
        expect(fromSqlite.drainedActiveType).toBe("number");
        expect(fromSqlite.spawned).toEqual([
          { worktree: worktrees["build-337a"]!, brief: "the first pending row" },
          { worktree: worktrees["build-338a"]!, brief: "the second pending row" },
        ]);
        expect(fromSqlite.rowsAfterDrain).toEqual([
          ["338", "launched", "t3", "base0000"],
          ["337", "launched", "t3", "base0000"],
        ]);
        expect(fromSqlite.secondDrain).toEqual({ launched: [], remaining_pending: 0, active: 2 });
        expect(fromSqlite.architectNotCounted).toBe(2);

        expect(fromSqlite.complexityType).toBe("number");
        expect(fromSqlite.complexityStored).toEqual([
          ["337", 5, "medium"],
          ["338", null, "complex"],
          ["339", 3, "simple"],
        ]);
        expect(fromSqlite.showRated).toEqual([
          "rated:     complexity 5/10 (medium)",
          "rated:     complexity 8/10 (complex, from tier complex)",
          "rated:     complexity 3/10 (simple)",
        ]);
      } finally {
        await pg?.close();
        await sqlite?.close();
        await lease.release();
        if (previousCreate === undefined) delete process.env.OMNISLASH_DB_CREATE;
        else process.env.OMNISLASH_DB_CREATE = previousCreate;
      }
    },
    PG_BUDGET,
  );
});
