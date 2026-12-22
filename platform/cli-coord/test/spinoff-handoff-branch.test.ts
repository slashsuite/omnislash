// A ticket shipped as several PRs, one after another: the handoff of a later PR names its own branch (`--branch`,
// or the branch the worktree has checked out), and a handed-off row is handed off afresh on it, so the sentinel
// gates the new PR. Fresh SQLite file per test, a real git repo in a temp dir for the branch reads, and the `sh`
// and T3 seams faked for the CLI path. No network.
import { eventsForItemFor, parsePayload } from "../../../apps/cli/src/events.ts";
import { liveRead, openRunsOnSeats } from "../../../apps/cli/test/role-run-fixture.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { freshDbPath, omnislashTeamFor, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { __setT3Seam, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import type { T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { getAgent, registerAgent } from "../src/agent.ts";
import { __setSh, assertHandoffCiForRow, enqueueSpinoff, getSpinoffRow, handoffBranchFor, isBranchName, markSpinoffReady, recordSpinoffVerdict, setSpinoffPhase } from "../src/commands/spinoff.ts";

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  restores.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function dbAt(): Database {
  const path = freshDbPath();
  restores.push(() => {
    for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
  });
  return openDb(path, { create: true });
}

/** A launched row on a tracker item, built on `part-1`, with its builder registered. */
async function seedLaunched(d: Database, worktree = "/wt/app-12"): Promise<{ id: number; itemId: string }> {
  const itemId = await createItem(d, { type: "task", title: "Ship in two PRs" });
  const { row } = await enqueueSpinoff(d, { ticketRef: itemId, repo: "/r/hackcove", branch: "part-1", mode: "interactive", brief: "b", launcher: "t3", worktree });
  d.query("UPDATE spinoff SET status = 'launched', agent_id = 'app-12', worktree = ?, item_id = ? WHERE id = ?").run(worktree, itemId, row.id);
  await registerAgent(d, { id: "app-12", ticket: itemId, branch: "part-1", worktree, status: "working", ttlS: 900 });
  return { id: row.id, itemId };
}

/** The same row handed off on `part-1` and already reported to the sentinel. */
async function seedHandedOff(d: Database): Promise<{ id: number; itemId: string }> {
  const seeded = await seedLaunched(d);
  await markSpinoffReady(d, (await getSpinoffRow(d, seeded.id))!);
  d.query("UPDATE spinoff SET reported_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(seeded.id);
  return seeded;
}

const notes = async (d: Database, itemId: string) => (await decisionsForItem(d, itemId)).map((x) => x.note ?? "");

describe("markSpinoffReady on a later PR's branch", () => {
  test("a handed-off row handed off on a new branch is a fresh handoff: branch, agent, phase and report reset", async () => {
    const d = dbAt();
    const { id, itemId } = await seedHandedOff(d);
    const res = await markSpinoffReady(d, (await getSpinoffRow(d, id))!, { note: "second PR" }, null, "part-2");
    expect(res.already).toBe(false);
    const row = (await getSpinoffRow(d, id))!;
    expect([row.status, row.branch, row.phase, row.reported_at]).toEqual(["ready-for-gate", "part-2", null, null]);
    expect((await getAgent(d, "app-12"))?.branch).toBe("part-2");
    expect(await notes(d, itemId)).toContain("branch part-1 → part-2: this handoff gates the PR on part-2");
    expect(await notes(d, itemId)).toContain("second PR");
  });

  test("the new PR waits for the sentinel afresh, from the owner's merge call or with a needs-human verdict", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    await setSpinoffPhase(d, id, "owner_merge_call");
    await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2");
    expect((await getSpinoffRow(d, id))!.phase).toBeNull();

    await recordSpinoffVerdict(d, (await getSpinoffRow(d, id))!, { verdict: "needs-human" });
    await expect(markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-3")).rejects.toThrow("--owner-yes");
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-2");
    await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-3", "given");
    const row = (await getSpinoffRow(d, id))!;
    expect([row.branch, row.phase]).toEqual(["part-3", null]);
  });

  test("a row whose builder id was its branch keeps that id when the branch moves", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    d.query("UPDATE spinoff SET repo = '/r/personal', agent_id = NULL WHERE id = ?").run(id);
    await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2");
    const row = (await getSpinoffRow(d, id))!;
    expect([row.branch, row.agent_id]).toEqual(["part-2", "part-1"]);
  });

  test("a building row handed off on a new branch moves to handed-off on it", async () => {
    const d = dbAt();
    const { id } = await seedLaunched(d);
    const res = await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2");
    expect(res.already).toBe(false);
    const row = (await getSpinoffRow(d, id))!;
    expect([row.status, row.branch, row.phase]).toEqual(["ready-for-gate", "part-2", null]);
    expect((await getAgent(d, "app-12"))?.branch).toBe("part-2");
  });

  test("the row's own branch is a repeat, as before", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    const res = await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-1");
    expect(res.already).toBe(true);
    expect((await getSpinoffRow(d, id))!.reported_at).toBe("2026-12-01T00:00:00.000Z");
  });

  test("the trunk and a landed row are refused, and the row keeps its branch", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    for (const trunk of ["main", "master"]) {
      await expect(markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, trunk)).rejects.toThrow(`cannot hand off ${trunk}`);
    }
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-1");
    d.query("UPDATE spinoff SET status = 'merged' WHERE id = ?").run(id);
    await expect(markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2")).rejects.toThrow("cannot hand off");
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-1");
  });

  test("a name that is not a branch is refused on the host, without git", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    const bads = ["-x", "--help", "main~0", "main^0", "part-1:x", "a..b", "a@{b", "a b", "a\tb", "a\x7fb", "a?b", "a*b", "a[b", "a\\b", "a//b", "x.lock", "x.lock/y", "x/", "/x", "x.", ".x", "x/.y", "@"];
    // Git resolves these to another branch or to the checked-out commit, so refs/heads/main would pass for a branch that is not the trunk.
    const refs = ["refs/heads/main", "refs/heads/part-2", "heads/main", "HEAD"];
    for (const bad of [...bads, ...refs]) {
      await expect(markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, bad)).rejects.toThrow("is not a branch name");
    }
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-1");
    expect(isBranchName("")).toBe(false);
    for (const good of ["part-2", "feat/refs/heads", "head", "refs-cleanup", "heads-up", "a/HEAD"]) expect([good, isBranchName(good)]).toEqual([good, true]);
  });

  test("a branch another live row of the repo holds is refused; a landed row's branch is free", async () => {
    const d = dbAt();
    const { id } = await seedHandedOff(d);
    const other = await createItem(d, { type: "task", title: "Other" });
    const { row: theirs } = await enqueueSpinoff(d, { ticketRef: other, repo: "/r/hackcove", branch: "part-2", mode: "interactive", brief: "b", launcher: "t3", worktree: "/wt/other" });
    d.query("UPDATE spinoff SET status = 'launched' WHERE id = ?").run(theirs.id);
    await expect(markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2")).rejects.toThrow(`branch part-2 is ${theirs.ticket_ref}'s (#${theirs.id}, building)`);
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-1");
    d.query("UPDATE spinoff SET status = 'merged' WHERE id = ?").run(theirs.id);
    await markSpinoffReady(d, (await getSpinoffRow(d, id))!, {}, null, "part-2");
    expect((await getSpinoffRow(d, id))!.branch).toBe("part-2");
  });
});

describe("handoffBranchFor reads the branch in the worktree", () => {
  function repo(): string {
    const wt = tempDir("handoff-branch-");
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", "-C", wt, ...args], { env: { ...Bun.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" } });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    git("init", "-q", "-b", "part-1");
    writeFileSync(join(wt, "a"), "a");
    git("add", "a");
    git("commit", "-qm", "a");
    git("branch", "part-2");
    git("branch", "main");
    return wt;
  }
  const row = (worktree: string) => ({ ticket_ref: "APP-12", branch: "part-1", worktree });

  test("a named branch that git has, or the checked-out one, is the target; the row's own branch is not", () => {
    const wt = repo();
    expect(handoffBranchFor(row(wt))).toBeNull();
    expect(handoffBranchFor(row(wt), "part-1")).toBeNull();
    expect(handoffBranchFor(row(wt), " part-2 ")).toBe("part-2");
    Bun.spawnSync(["git", "-C", wt, "checkout", "-q", "part-2"]);
    expect(handoffBranchFor(row(wt))).toBe("part-2");
    expect(handoffBranchFor(row(wt), "part-1")).toBeNull();
  });

  test("a branch git does not have, the trunk, and a worktree not on this disk are refused", () => {
    const wt = repo();
    expect(() => handoffBranchFor(row(wt), "part-9")).toThrow(`no branch part-9 in ${wt}. Nothing was handed off`);
    expect(() => handoffBranchFor(row(wt), "main")).toThrow("cannot hand off main");
    for (const bad of ["main~0", "main^0", "-q", "refs/heads/part-2", "heads/part-2", "HEAD"]) expect(() => handoffBranchFor(row(wt), bad)).toThrow("is not a branch name");
    Bun.spawnSync(["git", "-C", wt, "checkout", "-q", "main"]);
    expect(() => handoffBranchFor(row(wt))).toThrow("cannot hand off main");
    expect(handoffBranchFor(row("/nowhere/app-12"))).toBeNull();
    expect(() => handoffBranchFor(row("/nowhere/app-12"), "part-2")).toThrow("is not on this disk");
  });

  test("the CI check of a named branch reads that branch's tip, not the worktree's checked-out HEAD", () => {
    const wt = repo();
    writeFileSync(join(wt, "b"), "b");
    Bun.spawnSync(["git", "-C", wt, "checkout", "-q", "part-2"]);
    Bun.spawnSync(["git", "-C", wt, "add", "b"]);
    Bun.spawnSync(["git", "-C", wt, "-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "b"]);
    Bun.spawnSync(["git", "-C", wt, "checkout", "-q", "part-1"]);
    const tip = (ref: string) => Bun.spawnSync(["git", "-C", wt, "rev-parse", ref]).stdout.toString().trim();
    const pr = (head: string) =>
      JSON.stringify([{ number: 8, url: "https://github.com/o/r/pull/8", baseRefName: "main", mergeable: "MERGEABLE", headRefOid: head, statusCheckRollup: [{ __typename: "CheckRun", name: "gate", status: "COMPLETED", conclusion: "SUCCESS" }] }]);
    restores.push(
      __setSh((cmd, cwd) => {
        if (cmd[0] === "gh") return { ok: true, err: "", out: pr(tip(cmd[cmd.indexOf("--head") + 1]!)) };
        const r = Bun.spawnSync(cmd, cwd === undefined ? {} : { cwd });
        return { ok: r.exitCode === 0, out: r.stdout.toString(), err: r.stderr.toString() };
      }),
    );
    expect(tip("part-2")).not.toBe(tip("part-1"));
    expect(assertHandoffCiForRow({ worktree: wt, branch: "part-2" }).line).toBe(`ci: gate pass on ${tip("part-2").slice(0, 7)}`);
    expect(assertHandoffCiForRow({ worktree: wt, branch: "part-1" }).line).toBe(`ci: gate pass on ${tip("part-1").slice(0, 7)}`);
  });
});

describe("ob spinoff handoff --branch", () => {
  /** The worktree HEAD and its open PR's head: PR 2 has commits of its own. */
  let HEAD = "a".repeat(40);
  /** git and gh over the `sh` seam: a clean worktree, both branches known to git, and a green PR on each. */
  function fakeGitGh(): string[] {
    const prHeads: string[] = [];
    restores.push(
      __setSh((cmd) => {
        const line = cmd.join(" ");
        if (cmd[0] === "gh") {
          prHeads.push(cmd[cmd.indexOf("--head") + 1] ?? "");
          const number = prHeads.at(-1) === "part-2" ? 8 : 7;
          return { ok: true, err: "", out: JSON.stringify([{ number, url: `https://github.com/o/r/pull/${number}`, baseRefName: "main", mergeable: "MERGEABLE", headRefOid: HEAD, statusCheckRollup: [{ __typename: "CheckRun", name: "gate", status: "COMPLETED", conclusion: "SUCCESS" }] }]) };
        }
        if (line.includes("--porcelain")) return { ok: true, err: "", out: "" };
        if (line.includes("rev-list --count")) return { ok: true, err: "", out: "1\n" };
        if (line.includes("rev-parse --verify")) return { ok: true, err: "", out: `${HEAD}\n` };
        return { ok: true, err: "", out: "" };
      }),
    );
    return prHeads;
  }

  test("PR 1 then PR 2: the second handoff rebinds the row and the sentinel is told again", async () => {
    const dbPath = freshDbPath();
    const wt = tempDir("handoff-branch-cli-");
    mkdirSync(join(wt, ".github"), { recursive: true });
    const db = openDb(dbPath, { create: true });
    const { id, itemId } = await seedLaunched(db, wt);
    db.query("UPDATE spinoff SET repo = '/r/omnislash', base_sha = 'base123' WHERE id = ?").run(id);
    omnislashTeamFor(db, itemId);
    await registerAgent(db, { id: "sentinel-omnislash", worktree: "/r/omnislash", status: "working", launcher: "t3", sessionId: "sentinel-thread-1", ttlS: 900 });
    await openRunsOnSeats(db);
    db.close();
    const sends: T3SendInput[] = [];
    const unused = (name: string) => async () => {
      throw new Error(`${name} is not used by the note path`);
    };
    restores.push(
      __setT3Seam({
        interrupt: async () => {},
        projects: unused("projects"),
        capabilities: unused("capabilities"),
        list: unused("list"),
        read: liveRead,
        launch: unused("launch"),
        rename: unused("rename"),
        settle: async () => {},
        send: async (input: T3SendInput) => {
          sends.push(input);
        },
        queue: async () => ({ messages: [] }),
        pin: async () => {},
        unpin: async () => {},
        disableAutoSettle: async () => {},
        queueCancel: async () => {},
        wait: async () => ({ runId: null, status: "idle", timedOut: false }),
      } as unknown as T3Seam),
    );
    const prHeads = fakeGitGh();

    const first = await runCli(dbPath, ["spinoff", "handoff", itemId, "--note", "first PR"]);
    expect(first.code, first.err).toBe(0);
    expect(sends).toHaveLength(1);

    const repeat = await runCli(dbPath, ["spinoff", "handoff", itemId, "--note", "repeat"]);
    expect(repeat.code, repeat.err).toBe(0);
    HEAD = "b".repeat(40);
    const second = await runCli(dbPath, ["spinoff", "handoff", itemId, "--branch", "part-2", "--note", "second PR"]);
    expect(second.code, second.err).toBe(0);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.message).toContain("part-2");
    // The second handoff read the CI of the PR on part-2, not part-1's.
    expect(prHeads.at(-1)).toBe("part-2");
    const row = (await getSpinoffRow(openDb(dbPath), id))!;
    expect([row.status, row.branch]).toEqual(["ready-for-gate", "part-2"]);
    expect((await getAgent(openDb(dbPath), "app-12"))?.branch).toBe("part-2");

    const history = await eventsForItemFor(openDb(dbPath), itemId);
    const payloads = history.map((event) => parsePayload(event));
    const moves = payloads.filter((p) => p.event === "handoff");
    expect(moves).toHaveLength(2);
    for (const [label, n] of [["first", 7], ["second", 8]] as const) {
      expect(moves).toContainEqual(expect.objectContaining({ note: `${label} PR\n\nci: gate pass on ${n === 7 ? "aaaaaaa" : "bbbbbbb"}`, pr_urls: [`https://github.com/o/r/pull/${n}`] }));
    }
    expect(payloads.filter((p) => p.pr_urls)).toHaveLength(2);
    expect(history.some((event) => event.source === "github")).toBe(false);

    const trunk = await runCli(dbPath, ["spinoff", "handoff", itemId, "--branch", "main", "--note", "nope"]);
    expect(trunk.code).not.toBe(0);
    expect(trunk.err).toContain("cannot hand off main");
    expect(sends).toHaveLength(2);
  });
});
