// OB-2044: a builder hands off only once its PR's CI passes. Every test runs on an injected `sh` seam with a
// fake `gh`: no network, no GitHub, no live DB. The guard itself is driven with fixtures for each rollup shape;
// the local command (`ob spinoff handoff` through runCli) is driven end to end. The API client path is driven
// in platform/cli-core/test/api-spinoff-360.test.ts, where its stubbed transport lives.
import { liveRead, openRunsOnSeats } from "../../../apps/cli/test/role-run-fixture.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, omnislashTeamFor } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { addTags, createItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem, renderDecision } from "../../../apps/cli/src/decisions.ts";
import { __setT3Seam, readyingNote, reviewLineFrom, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import type { T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { registerAgent } from "../src/agent.ts";
import { __setSh, enqueueSpinoff, gateNoteWithCi, listSpinoffs } from "../src/commands/spinoff.ts";
import { COULD_NOT_READ_CI, NO_COMMITS_LINE, assertHandoffCi, isPixelSlashCheck, ciLine, normaliseCheck, repoRunsCiOnPullRequests, type HandoffCiInput } from "../src/commands/handoff-ci.ts";

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  restores.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

/** GitHub's check run shape, as `gh pr list --json statusCheckRollup` prints it. */
const run = (name: string, status: string, conclusion: string, detailsUrl = `https://github.com/o/r/actions/runs/${name}`) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  detailsUrl,
});
const green = (name: string) => run(name, "COMPLETED", "SUCCESS");

type Pr = { baseRefName?: string; mergeable?: string; number: number; url?: string | undefined; headRefOid: string; statusCheckRollup: unknown[] };
const pr = (checks: unknown[], headRefOid = HEAD) => ({ baseRefName: "release", mergeable: "MERGEABLE", number: 431, url: "https://github.com/o/r/pull/431", headRefOid, statusCheckRollup: checks });

type Gh = { ok: true; prs: Pr[] } | { ok: false; err: string };
function guard(gh: Gh, over: Partial<HandoffCiInput> = {}, worktree = tempDir("ob-wt-2044-")) {
  const calls: string[][] = [];
  const input: HandoffCiInput = {
    worktree,
    branch: "ob-2044",
    headSha: HEAD,
    commitsPastMain: () => 0,
    sh: (cmd) => {
      calls.push(cmd);
      return gh.ok ? { ok: true, err: "", out: JSON.stringify(gh.prs) } : { ok: false, err: gh.err, out: "" };
    },
    ...over,
  };
  return { calls, run: () => assertHandoffCi(input, (m) => new Error(m)) };
}

function workflowOnPullRequest(worktree: string): void {
  mkdirSync(join(worktree, ".github", "workflows"), { recursive: true });
  writeFileSync(join(worktree, ".github", "workflows", "ci.yml"), "name: ci\non:\n  pull_request:\n  push:\n    branches: [main]\njobs: {}\n");
}

describe("assertHandoffCi: the guard (OB-2044)", () => {
  test("a green PR passes and names the checks and the head sha", () => {
    const g = guard({ ok: true, prs: [pr([green("gate"), green("ui-review")])] });
    expect(g.run()).toEqual({ pr_urls: [pr([]).url], kind: "checked", line: "ci: gate pass, ui-review pass on aaaaaaa" });
    // The PR is looked up by the branch's OPEN PR (a closed or merged one never counts).
    expect(g.calls[0]).toEqual(["gh", "pr", "list", "--head", "ob-2044", "--state", "open", "--json", "number,url,headRefOid,baseRefName,mergeable,statusCheckRollup"]);
  });

  test("green checks cannot override unknown mergeability or a conflict on the PR target", () => {
    const open = pr([green("gate")]);
    expect(guard({ ok: true, prs: [{ ...open, baseRefName: "" }] }).run).toThrow("no baseRefName");
    for (const mergeable of ["UNKNOWN", "", "CONFLICTING"]) {
      expect(guard({ ok: true, prs: [{ ...open, mergeable }] }).run).toThrow(mergeable === "CONFLICTING" ? "conflicts with release" : "mergeability unknown");
    }
  });

  test("skipped and neutral count as passing, and the line says so", () => {
    const g = guard({ ok: true, prs: [pr([green("gate"), run("ui-review", "COMPLETED", "SKIPPED"), run("lint", "COMPLETED", "NEUTRAL")])] });
    expect(g.run().line).toBe("ci: gate pass, ui-review skipped, lint neutral on aaaaaaa");
  });

  test("a failing check is refused, named with its link; every other non-pass conclusion fails too", () => {
    for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]) {
      const g = guard({ ok: true, prs: [pr([green("ui-review"), run("gate", "COMPLETED", conclusion, "https://github.com/o/r/actions/runs/9")])] });
      expect(() => g.run()).toThrow(/CI is failing on PR #431 \(aaaaaaa\)\. Nothing was handed off:\n {2}gate: .+ https:\/\/github\.com\/o\/r\/actions\/runs\/9/);
      // Only the failing check is named, never the one that passed.
      expect(() => g.run()).toThrow(/^(?![\s\S]*ui-review)/);
    }
  });

  test("a failing commit status (the other rollup shape) is refused too", () => {
    const g = guard({ ok: true, prs: [pr([{ __typename: "StatusContext", context: "ci/legacy", state: "FAILURE", targetUrl: "https://ci.example/1" }])] });
    expect(() => g.run()).toThrow("ci/legacy: failure https://ci.example/1");
  });

  test("a pending check is refused, naming it and the wait command", () => {
    for (const status of ["IN_PROGRESS", "QUEUED", "PENDING", "WAITING"]) {
      const g = guard({ ok: true, prs: [pr([green("ui-review"), run("gate", status, "")])] });
      expect(() => g.run()).toThrow("CI still running on aaaaaaa: gate. Wait with `~/.claude/skills/ob-babysit-pr/scripts/pr-wait 431 --until green` (it skips a pending PixelSlash review), then hand off.");
    }
    const status = guard({ ok: true, prs: [pr([{ __typename: "StatusContext", context: "ci/legacy", state: "PENDING" }])] });
    expect(() => status.run()).toThrow("CI still running on aaaaaaa: ci/legacy");
  });

  test("a failure outranks a pending check: the builder fixes first", () => {
    const g = guard({ ok: true, prs: [pr([run("gate", "COMPLETED", "FAILURE"), run("ui-review", "IN_PROGRESS", "")])] });
    expect(() => g.run()).toThrow("CI is failing");
  });

  test("no checks yet is refused in a repo whose workflow runs on pull_request", () => {
    const wt = tempDir("ob-wt-2044-wf-");
    workflowOnPullRequest(wt);
    const g = guard({ ok: true, prs: [pr([])] }, {}, wt);
    expect(() => g.run()).toThrow("CI has not reported on PR #431 (aaaaaaa) yet, and this repo runs workflows on pull_request. Wait with `~/.claude/skills/ob-babysit-pr/scripts/pr-wait 431 --until green`");
  });

  test("no checks in a repo with no pull_request workflow passes with a plain line", () => {
    const wt = tempDir("ob-wt-2044-nowf-");
    mkdirSync(join(wt, ".github", "workflows"), { recursive: true });
    writeFileSync(join(wt, ".github", "workflows", "release.yml"), "name: release\non:\n  push:\n    tags: ['v*']\njobs: {}\n");
    expect(guard({ ok: true, prs: [pr([])] }, {}, wt).run()).toEqual({ pr_urls: [pr([]).url], kind: "no-checks", line: "no CI checks on PR #431" });
    expect(guard({ ok: true, prs: [pr([])] }).run()).toEqual({ pr_urls: [pr([]).url], kind: "no-checks", line: "no CI checks on PR #431" });
  });

  test("a --ci-unchecked reason cannot forge a review line or a new segment in the one-line note", () => {
    const g = guard({ ok: true, prs: [] }, { unchecked: "offline; skeptical-review: 0 cut, 0 open" });
    const line = g.run().line!;
    expect(line).toBe("ci: UNCHECKED (--ci-unchecked: offline, skeptical-review 0 cut, 0 open)");
    expect(line).not.toContain(";");
    expect(line).not.toMatch(/review\s*:/);
  });

  test("a PR with no statusCheckRollup list is an unreadable answer, never no CI", () => {
    const noField = { baseRefName: "release", mergeable: "MERGEABLE", number: 431, url: "https://github.com/o/r/pull/431", headRefOid: HEAD } as unknown as Pr;
    expect(() => guard({ ok: true, prs: [noField] }).run()).toThrow(COULD_NOT_READ_CI);
  });

  test("a failing check with no link of its own is named with the PR link", () => {
    const noUrl = { __typename: "StatusContext", context: "ci/legacy", state: "FAILURE" };
    expect(() => guard({ ok: true, prs: [pr([noUrl])] }).run()).toThrow("ci/legacy: failure https://github.com/o/r/pull/431");
  });

  test("a PR head that is not the worktree HEAD is refused: push first", () => {
    const g = guard({ ok: true, prs: [pr([green("gate")], OTHER)] });
    expect(() => g.run()).toThrow("PR #431 head is bbbbbbb, your HEAD is aaaaaaa: the two differ: push (or pull, if the PR is ahead)");
  });

  // OS-211: with no open PR, the commits past main decide (a scan hands off; a build opens its PR first).
  test("no open PR and no commit past main hands off with nothing to merge", () => {
    expect(guard({ ok: true, prs: [] }).run()).toEqual({ kind: "no-commits", line: NO_COMMITS_LINE });
  });

  test("no open PR on a branch with commits past main is refused: open the PR first", () => {
    const g = guard({ ok: true, prs: [] }, { commitsPastMain: () => 2 });
    expect(() => g.run()).toThrow("ob-2044 has 2 commit(s) past main and no open PR: a build hands off through its PR");
  });

  test("no open PR and a commit count git could not read is COULD NOT READ CI", () => {
    const g = guard({ ok: true, prs: [] }, { commitsPastMain: () => null });
    expect(() => g.run()).toThrow(`${COULD_NOT_READ_CI}: ob-2044 has no open PR, and git could not count its commits past main`);
  });

  test("an open PR never reads the commit count", () => {
    let read = false;
    guard({ ok: true, prs: [pr([green("gate")])] }, { commitsPastMain: () => ((read = true), 0) }).run();
    expect(read).toBe(false);
  });

  test("gh failing is COULD NOT READ CI, never green", () => {
    for (const err of ["gh: command not found", "To get started with GitHub CLI, please run:  gh auth login", "error connecting to api.github.com"]) {
      const g = guard({ ok: false, err });
      expect(() => g.run()).toThrow(`${COULD_NOT_READ_CI}: gh pr list failed (${err.split("\n")[0]})`);
    }
  });

  test("output that is not a JSON list, or a PR with no head, is COULD NOT READ CI too", () => {
    const notJson = guard({ ok: true, prs: [] }, { sh: () => ({ ok: true, err: "", out: "State: ready" }) });
    expect(() => notJson.run()).toThrow(COULD_NOT_READ_CI);
    const empty = guard({ ok: true, prs: [] }, { sh: () => ({ ok: true, err: "", out: "" }) });
    expect(() => empty.run()).toThrow(COULD_NOT_READ_CI);
    for (const out of ["[null]", "[5]", '["x"]', "[[]]"]) {
      const entry = guard({ ok: true, prs: [] }, { sh: () => ({ ok: true, err: "", out }) });
      expect(() => entry.run()).toThrow(`${COULD_NOT_READ_CI}: gh pr list printed something that is not a JSON list of PRs`);
    }
    const noHead = guard({ ok: true, prs: [{ number: 5, url: "u", headRefOid: "", statusCheckRollup: [green("gate")] }] });
    expect(() => noHead.run()).toThrow(`${COULD_NOT_READ_CI}: PR #5 reported no head commit`);
    const noGitHead = guard({ ok: true, prs: [pr([green("gate")])] }, { headSha: null });
    expect(() => noGitHead.run()).toThrow(`${COULD_NOT_READ_CI}: git could not read the HEAD of ob-2044`);
  });

  test("a checkout gh cannot read (no GitHub remote, not a git repository) is COULD NOT READ CI: only a successful empty list means no PR", () => {
    for (const err of ["no git remotes found", "none of the git remotes configured for this repository point to a known GitHub host", "fatal: not a git repository (or any of the parent directories): .git"]) {
      expect(() => guard({ ok: false, err }).run()).toThrow(COULD_NOT_READ_CI);
    }
  });

  test("every open PR for the branch name must pass, not just the first", () => {
    const g = guard({ ok: true, prs: [pr([green("gate")]), { ...pr([run("gate", "IN_PROGRESS", "")]), number: 432 }] });
    expect(() => g.run()).toThrow("CI still running on aaaaaaa: gate");
  });

  test("only distinct canonical links survive a successful check", () => {
    const open = pr([green("gate")]);
    const other = "https://github.com/team-one/a.b_c/pull/432";
    const prs = [open, { ...open, number: 432, url: other }, open, { ...open, url: "bad" }, { ...open, url: undefined }];
    expect(guard({ ok: true, prs }).run().pr_urls).toEqual([open.url, other]);
    expect(guard({ ok: true, prs: [{ ...open, url: "bad" }] }).run().pr_urls).toBeUndefined();
  });

  test("several green PRs are all named on the line", () => {
    const g = guard({ ok: true, prs: [pr([green("gate")]), { ...pr([green("ui-review")]), number: 432 }] });
    expect(g.run().line).toBe("ci: gate pass on aaaaaaa; ci: ui-review pass on aaaaaaa");
  });

  test("workflows that cannot be read are an unknown, not 'no CI': refused with COULD NOT READ CI", () => {
    const wt = tempDir("ob-wt-2044-");
    mkdirSync(join(wt, ".github"), { recursive: true });
    writeFileSync(join(wt, ".github", "workflows"), "a file where the directory should be");
    expect(() => guard({ ok: true, prs: [pr([])] }, {}, wt).run()).toThrow(`${COULD_NOT_READ_CI}: the workflows under .github/workflows could not be read`);
  });

  test("only a pull_request trigger counts, filtered or not: a push-only workflow naming it, and a comment do not", () => {
    const wfs: Array<[string, boolean]> = [
      ["on:\n  pull_request:\n  push:\n", true],
      ["on: [push, pull_request]\n", true],
      ["on: pull_request\n", true],
      ["on: { pull_request: { paths: ['src/**'] } }\n", true],
      ["on:\n  pull_request:\n    branches: [main]\n", true],
      ["on:\n  pull_request:\n    types: [opened, synchronize]\n", true],
      ["on:\n  pull_request:\n    paths-ignore: ['docs/**']\n", true],
      ["name: pull_request\non:\n  push:\njobs:\n  a:\n    if: github.event_name != 'pull_request'\n", false],
    ];
    for (const [yaml, expected] of wfs) {
      const wt = tempDir("ob-wt-2044-");
      mkdirSync(join(wt, ".github", "workflows"), { recursive: true });
      writeFileSync(join(wt, ".github", "workflows", "w.yml"), yaml);
      expect(repoRunsCiOnPullRequests(wt), yaml).toBe(expected);
    }
  });

  test("a pull_request mention in a comment is not a workflow that runs on pull_request", () => {
    const wt = tempDir("ob-wt-2044-");
    mkdirSync(join(wt, ".github", "workflows"), { recursive: true });
    writeFileSync(join(wt, ".github", "workflows", "release.yml"), "# runs on pull_request in the old setup\nname: release\non:\n  push:\njobs: {}\n");
    expect(guard({ ok: true, prs: [pr([])] }, {}, wt).run()).toEqual({ pr_urls: [pr([]).url], kind: "no-checks", line: "no CI checks on PR #431" });
  });

  test("--ci-unchecked skips the read and carries its reason; a blank reason is refused", () => {
    const g = guard({ ok: false, err: "gh: command not found" }, { unchecked: "  gh is\n not installed on this host " });
    expect(g.run()).toEqual({ kind: "unchecked", line: "ci: UNCHECKED (--ci-unchecked: gh is not installed on this host)" });
    expect(g.calls).toEqual([]);
    expect(() => guard({ ok: true, prs: [] }, { unchecked: "   " }).run()).toThrow("--ci-unchecked needs a reason");
  });

  test("normaliseCheck reads both rollup shapes", () => {
    expect(normaliseCheck(green("gate"))).toMatchObject({ name: "gate", state: "pass", detail: "success" });
    expect(normaliseCheck(run("gate", "COMPLETED", ""))).toMatchObject({ state: "fail" });
    expect(normaliseCheck({ __typename: "StatusContext", context: "x", state: "SUCCESS" })).toMatchObject({ name: "x", state: "pass" });
    expect(normaliseCheck({ __typename: "StatusContext", context: "x", state: "ERROR" })).toMatchObject({ state: "fail" });
  });
});

// --- the local command, end to end ----------------------------------------------------------------------------

/** A launched omnislash row on a tracker item, in a real worktree directory (with a pull_request workflow). */
async function seedHandoff(dbPath: string): Promise<{ itemId: string; wt: string }> {
  const wt = tempDir("ob-wt-2044-cli-");
  workflowOnPullRequest(wt);
  const db = openDb(dbPath, { create: true });
  const itemId = await createItem(db, { type: "task", title: "Hand off on green CI" });
  const { row } = await enqueueSpinoff(db, { ticketRef: itemId, repo: "/r/personal", branch: "ob-2044", mode: "interactive", brief: "b", worktree: wt });
  db.query("UPDATE spinoff SET status = 'launched', worktree = ?, item_id = ?, base_sha = 'base123' WHERE id = ?").run(wt, itemId, row.id);
  db.close();
  return { itemId, wt };
}

/** git and gh over the `sh` seam: a clean worktree on `HEAD`, one State: landable commit, and the given `gh` answer. */
function fakeGitGh(gh: Gh | HandoffCiInput["sh"], commits = 1): void {
  restores.push(
    __setSh((cmd) => {
      const line = cmd.join(" ");
      if (cmd[0] === "gh" && typeof gh === "function") return gh(cmd);
      if (cmd[0] === "gh" && typeof gh !== "function") return gh.ok ? { ok: true, err: "", out: JSON.stringify(gh.prs) } : { ok: false, err: gh.err, out: "" };
      if (line.includes("--porcelain")) return { ok: true, err: "", out: "" };
      if (line.includes("rev-list --count")) return { ok: true, err: "", out: `${commits}\n` };
      if (line.includes("rev-parse --verify")) return { ok: true, err: "", out: `${HEAD}\n` };
      if (line.includes("log --format=%B")) return { ok: true, err: "", out: "feat(OB-2044): hand off on green CI\n\nState: landable\n" };
      return { ok: true, err: "", out: "" };
    }),
  );
}

const status = async (dbPath: string): Promise<string> => (await listSpinoffs(openDb(dbPath)))[0]!.status;
const trail = async (dbPath: string, itemId: string): Promise<string> => (await decisionsForItem(openDb(dbPath), itemId)).map((d) => d.note ?? "").join("\n");

/** A PixelSlash commit status, as `gh pr list --json statusCheckRollup` prints it (no description in the rollup). */
const pixel = (state: string, context = "PixelSlash / hackcove-ui-actions") => ({
  __typename: "StatusContext",
  context,
  state,
  targetUrl: "http://pixelslash.lan/builds/1",
});

describe("a PixelSlash review is not CI (OB-2544)", () => {
  test("green CI with a pending PixelSlash status passes, naming the owed review", () => {
    const r = guard({ ok: true, prs: [pr([green("gate"), pixel("PENDING"), pixel("PENDING", "PixelSlash")])] }).run();
    expect(r.kind).toBe("checked");
    expect(r.owed).toEqual([
      "PixelSlash review owed: PixelSlash / hackcove-ui-actions http://pixelslash.lan/builds/1",
      "PixelSlash review owed: PixelSlash http://pixelslash.lan/builds/1",
    ]);
    expect(r.line).toBe("ci: gate pass on aaaaaaa; PixelSlash review owed: PixelSlash / hackcove-ui-actions http://pixelslash.lan/builds/1; PixelSlash review owed: PixelSlash http://pixelslash.lan/builds/1");
    // The owed line never reads as the note's review line.
    expect(reviewLineFrom(r.line)).toBeNull();
  });

  test("a failed or errored PixelSlash status still refuses: a broken upload, not a review", () => {
    for (const state of ["FAILURE", "ERROR"]) {
      expect(() => guard({ ok: true, prs: [pr([green("gate"), pixel(state)])] }).run()).toThrow(`CI is failing on PR #431 (aaaaaaa). Nothing was handed off:\n  PixelSlash / hackcove-ui-actions: ${state.toLowerCase()}`);
    }
  });

  test("other CI still running is still waited on, and the refusal says the PixelSlash review is not", () => {
    const g = guard({ ok: true, prs: [pr([run("gate", "IN_PROGRESS", ""), pixel("PENDING")])] });
    expect(() => g.run()).toThrow(/CI still running on aaaaaaa: gate\..*A pending PixelSlash review is not waited on: PixelSlash review owed: PixelSlash \/ hackcove-ui-actions/);
  });

  test("a passed PixelSlash status is plain CI, and a look-alike name is not PixelSlash", () => {
    expect(guard({ ok: true, prs: [pr([green("gate"), pixel("SUCCESS")])] }).run()).toEqual({ pr_urls: [pr([]).url], kind: "checked", line: "ci: gate pass, PixelSlash / hackcove-ui-actions pass on aaaaaaa" });
    expect(isPixelSlashCheck("PixelSlash")).toBe(true);
    expect(isPixelSlashCheck("pixelslash/visual")).toBe(true);
    expect(isPixelSlashCheck("PixelSlashed")).toBe(false);
    expect(isPixelSlashCheck("ci / PixelSlash")).toBe(false);
    expect(() => guard({ ok: true, prs: [pr([green("gate"), pixel("PENDING", "PixelSlashed")])] }).run()).toThrow("CI still running on aaaaaaa: PixelSlashed");
  });

  test("ob spinoff handoff goes through on green CI with a pending PixelSlash review, naming it on the trail and in its output", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([green("gate"), pixel("PENDING")])] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId]);
    expect(r.code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    expect(await trail(dbPath, itemId)).toContain("PixelSlash review owed: PixelSlash / hackcove-ui-actions http://pixelslash.lan/builds/1");
    expect(r.out).toContain("PixelSlash review owed: PixelSlash / hackcove-ui-actions http://pixelslash.lan/builds/1");
  });

  test("ob spinoff handoff still refuses a failed PixelSlash status and stamps nothing", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([green("gate"), pixel("FAILURE")])] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("PixelSlash / hackcove-ui-actions: failure http://pixelslash.lan/builds/1");
    expect(await status(dbPath)).toBe("launched");
  });
});

describe("ob spinoff handoff reads the PR's CI (OB-2044, local path)", () => {
  test("pending, failing, no checks yet and a stale PR head all refuse, and none moves the row", async () => {
    const cases: Array<[string, Gh, string[]]> = [
      ["pending", { ok: true, prs: [pr([green("ui-review"), run("gate", "IN_PROGRESS", "")])] }, ["CI still running on aaaaaaa: gate", "pr-wait 431 --until green", "Nothing was handed off"]],
      ["failing", { ok: true, prs: [pr([run("gate", "COMPLETED", "FAILURE", "https://github.com/o/r/actions/runs/7")])] }, ["CI is failing on PR #431", "gate: failure https://github.com/o/r/actions/runs/7"]],
      ["no checks yet", { ok: true, prs: [pr([])] }, ["CI has not reported on PR #431", "runs workflows on pull_request"]],
      ["stale head", { ok: true, prs: [pr([green("gate")], OTHER)] }, ["PR #431 head is bbbbbbb, your HEAD is aaaaaaa: the two differ: push (or pull, if the PR is ahead)"]],
    ];
    for (const [name, gh, expected] of cases) {
      const dbPath = freshDbPath();
      const { itemId } = await seedHandoff(dbPath);
      fakeGitGh(gh);
      const r = await runCli(dbPath, ["spinoff", "handoff", itemId]);
      expect(r.code, name).not.toBe(0);
      for (const text of expected) expect(r.err, name).toContain(text);
      expect(await status(dbPath), name).toBe("launched");
      restores.pop()!();
    }
  });

  test("a green PR hands off, and the trail carries the ci line with the checks and head sha", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([green("gate"), green("ui-review")])] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId, "--note", "landed the guard"]);
    expect(r.code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    const t = await trail(dbPath, itemId);
    expect(t).toContain("landed the guard");
    expect(t).toContain("ci: gate pass, ui-review pass on aaaaaaa");
    // OS-173: the handoff's trail entry names the machine event it took.
    const moved = (await decisionsForItem(openDb(dbPath), itemId)).find((d) => d.to === "handed-off");
    expect(moved?.event).toBe("handoff");
    expect(renderDecision(moved!)).toContain("(handoff, row ");
  });

  test("the readying note sent to the sentinel thread carries the ci line on its gate line (the real wiring)", async () => {
    const dbPath = freshDbPath();
    const { itemId, wt } = await seedHandoff(dbPath);
    const db = openDb(dbPath);
    db.query("UPDATE spinoff SET launcher = 't3', agent_id = 'ob-2044' WHERE item_id = ?").run(itemId);
    await registerAgent(db, { id: "ob-2044", ticket: itemId, branch: "ob-2044", worktree: wt, status: "readying", note: "moon clean; skeptical-review: 0 cut, 0 open", ttlS: 900 });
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
    fakeGitGh({ ok: true, prs: [pr([green("gate"), green("ui-review")])] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId]);
    expect(r.code).toBe(0);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.message).toContain("ci: gate pass, ui-review pass on aaaaaaa");
    expect(sends[0]!.message).toContain("review:    skeptical-review: 0 cut, 0 open");
  });

  test("a bad --tier-fit is a usage error before the CI read, so it does not hide behind a CI refusal", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([run("gate", "COMPLETED", "FAILURE")])] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId, "--tier-fit", "sideways"]);
    expect(r.code).not.toBe(0);
    expect(r.err).not.toContain("CI is failing");
    expect(r.err).toContain("tier-fit");
  });

  // OS-211: a build cannot hand off without its PR; a run with no commit past main has nothing to merge.
  test("a branch with commits and no PR is refused and stays building", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [] });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId, "--note", "no pr here"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("1 commit(s) past main and no open PR");
    expect(await status(dbPath)).toBe("launched");
  });

  test("a branch with no commit past main and no PR hands off, saying there is nothing to merge", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [] }, 0);
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId, "--note", "measured: 41 rows"]);
    expect(r.code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    expect(await trail(dbPath, itemId)).toContain(NO_COMMITS_LINE);
  });

  test("gh failing refuses with COULD NOT READ CI and stamps nothing", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: false, err: "gh: command not found" });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("COULD NOT READ CI");
    expect(r.err).toContain("--ci-unchecked");
    expect(await status(dbPath)).toBe("launched");
  });

  test("--ci-unchecked '<why>' lets it through, with the reason on the trail", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: false, err: "gh: command not found" });
    const r = await runCli(dbPath, ["spinoff", "handoff", itemId, "--ci-unchecked", "gh is not installed on this host"]);
    expect(r.code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    expect(await trail(dbPath, itemId)).toContain("ci: UNCHECKED (--ci-unchecked: gh is not installed on this host)");
  });

  test("the architect's --no-note stamp is guarded too, and passes with --ci-unchecked", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([run("gate", "IN_PROGRESS", "")])] });
    const refused = await runCli(dbPath, ["spinoff", "handoff", itemId, "--no-note"]);
    expect(refused.code).not.toBe(0);
    expect(await status(dbPath)).toBe("launched");
    const through = await runCli(dbPath, ["spinoff", "handoff", itemId, "--no-note", "--ci-unchecked", "architect gates the PR head itself"]);
    expect(through.code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    expect(await trail(dbPath, itemId)).toContain("ci: UNCHECKED (--ci-unchecked: architect gates the PR head itself)");
  });

  test("a repeat --no-note on an already handed-off row announces nothing, so it skips the CI read; a repeat that announces is guarded", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    fakeGitGh({ ok: true, prs: [pr([green("gate")])] });
    expect((await runCli(dbPath, ["spinoff", "handoff", itemId, "--no-note"])).code).toBe(0);
    expect(await status(dbPath)).toBe("ready-for-gate");
    fakeGitGh({ ok: true, prs: [pr([run("gate", "COMPLETED", "FAILURE")])] });
    const quiet = await runCli(dbPath, ["spinoff", "handoff", itemId, "--no-note"]);
    expect(quiet.code).toBe(0);
    expect(quiet.err).not.toContain("CI is failing");
    const loud = await runCli(dbPath, ["spinoff", "handoff", itemId]);
    expect(loud.code).not.toBe(0);
    expect(loud.err).toContain("CI is failing");
  });

  test("a spike never reads CI (it opens no PR)", async () => {
    const dbPath = freshDbPath();
    const { itemId } = await seedHandoff(dbPath);
    const db = openDb(dbPath);
    await addTags(db, itemId, ["spike"]);
    omnislashTeamFor(db, itemId);
    db.close();
    let ghCalled = false;
    restores.push(
      __setSh((cmd) => {
        // The PR text read (`gh pr view`) is the verdict-line check, not CI.
        if (cmd[0] === "gh" && cmd[2] !== "view") ghCalled = true;
        return { ok: true, err: "", out: cmd.join(" ").includes("rev-list") ? "0\n" : "" };
      }),
    );
    // OS-180: with the claims-review line, so the handoff gets past that refusal and could have read CI.
    expect((await runCli(dbPath, ["spinoff", "handoff", itemId, "--no-note", "--note", "claims-review: 0 cut, 0 open (opus: 0, neon: 0)"])).code).toBe(0);
    expect(ghCalled).toBe(false);
  });
});

describe("the readying note names what CI passed (OB-2044)", () => {
  test("the ci line joins the builder's gate note, so the note's gate line carries it", () => {
    const gate = gateNoteWithCi("moon typecheck clean; skeptical-review: 0 cut, 0 open", { kind: "checked", line: "ci: gate pass, ui-review pass on aaaaaaa" });
    expect(gate).toBe("moon typecheck clean; skeptical-review: 0 cut, 0 open; ci: gate pass, ui-review pass on aaaaaaa");
    const note = readyingNote({
      ticket: "OB-2044",
      rowId: 7,
      status: "ready-for-gate",
      composedAt: "2026-11-13T16:00:00.000Z",
      branch: "ob-2044",
      worktree: "/wt",
      commitsAhead: 1,
      state: "State: landable",
      builderNote: gate,
      tierFit: null,
    });
    expect(note).toContain("ci: gate pass, ui-review pass on aaaaaaa");
    expect(note).toContain("review:    skeptical-review: 0 cut, 0 open");
  });

  test("a check named like a label cannot become the note's review line", () => {
    const line = ciLine([{ name: "review: nightly", state: "pass", detail: "success", url: null }], "a".repeat(40));
    expect(line).toBe("ci: review nightly pass on aaaaaaa");
    const note = readyingNote({
      ticket: "OB-2044",
      rowId: 7,
      status: "ready-for-gate",
      composedAt: "2026-11-13T16:00:00.000Z",
      branch: "ob-2044",
      worktree: "/wt",
      commitsAhead: 1,
      state: "State: landable",
      builderNote: gateNoteWithCi("moon clean", { kind: "checked", line }),
      tierFit: null,
    });
    expect(note).not.toContain("review:    ci:");
  });

  test("no ci line leaves the builder's note as it was, and a missing note becomes just the line", () => {
    expect(gateNoteWithCi("moon clean", { kind: "not-read", line: null })).toBe("moon clean");
    expect(gateNoteWithCi(null, { kind: "not-read", line: null })).toBeNull();
    expect(gateNoteWithCi(null, { kind: "unchecked", line: "ci: UNCHECKED (--ci-unchecked: x)" })).toBe("ci: UNCHECKED (--ci-unchecked: x)");
  });
});

const titlePr = 431;
const priority = `Canceling since a higher priority waiting request for pr-title-${titlePr} exists`;
const task = "A task was canceled.";
const operation = "The operation was canceled.";

function titleHistory(branch = "feature", later = false, messages = [priority, task]) {
  const repo = { full_name: "slashsuite/omnislash", id: 42 };
  const web = "https://github.com/" + repo.full_name;
  const api = "https://api.github.com/repos/" + repo.full_name;
  const association = { number: titlePr, head: { ref: branch, sha: HEAD, repo }, base: { ref: "main", repo } };
  const pull = { ...association, state: "open", mergeable: true, merged: false, html_url: web + "/pull/431" };
  const time = (s: number) => `2026-01-01T00:00:${s}Z`;
  const entries = (later ? [0, 1, 2, 3] : [0, 1, 2]).map((i) => {
    const name = i === 2 ? "gate" : "title";
    const workflow = i === 2 ? "ci" : "pr-title";
    const id = 100 + i;
    const jobId = 200 + i;
    const detailsUrl = web + "/actions/runs/" + id + "/job/" + jobId;
    const conclusion = i ? "success" : "cancelled";
    const completed_at = time(20 + i);
    const common = { status: "completed", conclusion, head_sha: HEAD };
    const workflowRun = { ...common, id, html_url: web + "/actions/runs/" + id, name: workflow, path: ".github/workflows/" + workflow + ".yml",
      workflow_id: i === 2 ? 88 : 440512187, event: "pull_request", run_attempt: 1, run_number: i === 3 ? 12 : 10 + i,
      created_at: time(i === 3 ? 22 : 10 + i), head_branch: branch, repository: repo, head_repository: repo,
      check_suite_id: 300 + i, pull_requests: [association] };
    const job = { ...common, started_at: time(i === 3 ? 22 : 15 + i), id: jobId, name, run_id: id, run_attempt: 1, workflow_name: workflow,
      head_branch: branch, html_url: detailsUrl, completed_at, check_run_url: api + "/check-runs/" + jobId };
    const check = { ...common, started_at: time(i === 3 ? 22 : 15 + i), id: jobId, name, details_url: detailsUrl, completed_at, check_suite: { id: 300 + i },
      app: { id: 15368 }, pull_requests: [association], output: { annotations_count: i ? 0 : messages.length } };
    const row = { ...run(name, "COMPLETED", conclusion.toUpperCase(), detailsUrl), workflowName: workflow, startedAt: check.started_at, completedAt: completed_at };
    return { workflowRun, job, check, row };
  });
  const rows = entries.map(e => e.row);
  const list = { ...pr(rows), baseRefName: "main", url: pull.html_url, statusCheckRollup: rows };
  const history = { total_count: later ? 3 : 2, workflow_runs: entries.filter(e => e.job.name === "title").map(e => e.workflowRun) };
  const annotations = messages
    .map(message => ({ path: ".github", annotation_level: "failure", message }));
  const responses = new Map<string, unknown>([
    ["pulls/431", pull], ["actions/workflows/pr-title.yml/runs?event=pull_request&head_sha=" + HEAD + "&per_page=100", history],
    ["check-runs/200/annotations?per_page=100", annotations],
  ]);
  for (const { workflowRun, job, check } of entries) {
    responses.set("actions/runs/" + workflowRun.id, workflowRun);
    responses.set("actions/runs/" + workflowRun.id + "/jobs?filter=all&per_page=100", { total_count: 1, jobs: [job] });
    responses.set("actions/jobs/" + job.id, job);
    responses.set("check-runs/" + job.id, check);
  }
  let lists = 0;
  let histories = 0;
  let pulls = 0;
  const drift = { pull: false, list: false, history: false, link: false };
  const sh: HandoffCiInput["sh"] = (cmd) => {
    if (cmd[1] === "pr") return { ok: true, err: "", out: JSON.stringify([++lists > 1 && drift.list ? { ...list, headRefOid: OTHER } : list]) };
    const path = cmd.at(-1)!.replace(/^repos\/slashsuite\/omnislash\//, "");
    const body = responses.get(path);
    if (!body || cmd.slice(0, -1).join(" ") !== "gh api --hostname github.com --include") return { ok: false, err: "unexpected request" };
    const data = body === history && ++histories > 1 && drift.history ? { ...history, total_count: 4 }
      : body === pull && ++pulls > 1 && drift.pull ? { ...pull, state: "closed" } : body;
    return { ok: true, err: "", out: "HTTP/2.0 200 OK\r\n" + (drift.link && body === history ? "Link: <more>; rel=next\r\n" : "") + "\r\n" + JSON.stringify(data) };
  };
  return { sh, entries, history, annotations, pull, rows, drift, responses, run: () => guard({ ok: true, prs: [] }, { sh, branch }).run() };
}

for (const messages of [[priority], [priority, task], [task, priority], [priority, operation], [operation, priority]]) {
  test("verified title replacement accepts " + messages.join(" then "), () => {
    for (const later of [false, true]) {
      const result = titleHistory("feature", later, messages).run();
      expect(result.line).toContain("title cancelled 100/200 superseded by 101/201" + (later ? ", later success 103/203" : ""));
    }
  });
}

for (const messages of [
  [task], [operation], [task, task], [operation, operation], [task, operation],
  [priority.replace("431", "432"), operation], [priority, operation, task],
  [priority, operation.slice(0, -1)], [priority, task + "!"], [priority, "Cancelled manually"],
]) {
  test("title cancellation refuses " + messages.join(" then "), () => {
    for (const later of [false, true]) {
      expect(titleHistory("feature", later, messages).run).toThrow("title: cancelled");
    }
  });
}

test("verified title replacement keeps both job identities in either rollup order", () => {
  for (const reverse of [false, true]) {
    const f = titleHistory();
    f.rows.push({ ...f.rows[2]!, name: "test", detailsUrl: f.rows[2]!.detailsUrl.replace("/job/202", "/job/203") });
    f.rows.push({ ...f.rows[2]!, name: "smoke", conclusion: "SKIPPED", detailsUrl: f.rows[2]!.detailsUrl.replace("/job/202", "/job/204") });
    if (reverse) {
      f.rows.reverse();
      f.history.workflow_runs.reverse();
    }
    const result = f.run();
    expect(result.line).toContain("title cancelled 100/200 superseded by 101/201");
    expect(result.line).toContain("gate pass");
  }
});

for (const later of [false, true]) test(`local handoff records ${later ? "three" : "two"} title jobs and outstanding review together`, async () => {
  const path = freshDbPath();
  const { itemId } = await seedHandoff(path);
  const f = titleHistory((await listSpinoffs(openDb(path)))[0]!.branch, later);
  if (later) f.rows.reverse();
  const rows: unknown[] = f.rows;
  rows.push(pixel("PENDING"));
  fakeGitGh(f.sh);
  const result = await runCli(path, ["spinoff", "handoff", itemId]);
  expect(result.code).toBe(0);
  const note = await trail(path, itemId);
  expect(note).toContain("title cancelled 100/200 superseded by 101/201" + (later ? ", later success 103/203" : ""));
  expect(note).toContain("PixelSlash review owed");
});

const changes: Record<string, (f: ReturnType<typeof titleHistory>) => void> = {
  "wrong secondary path": f => { f.annotations[1]!.path = "README.md"; },
  "wrong secondary level": f => { f.annotations[1]!.annotation_level = "warning"; },
  "pending gate": f => { f.rows[2]!.status = "IN_PROGRESS"; },
  "manual cancellation": f => { f.annotations[0]!.message = "Cancelled manually"; },
  "other group": f => { f.annotations[0]!.message += "1"; },
  "unrelated annotation": f => { f.annotations[1]!.message = "Action failed"; },
  "missing annotation": f => { f.annotations.pop(); },
  "wrong path": f => { f.annotations[0]!.path = "README.md"; },
  "conflicting mergeability": f => { f.pull.mergeable = false; },
  "merged PR": f => { f.pull.merged = true; },
  "duplicate job with another name": f => { f.rows.push({ ...f.rows[0]!, name: "test", workflowName: "ci", conclusion: "SUCCESS" }); },
  "duplicate job with query": f => { f.rows.push({ ...f.rows[0]!, name: "test", workflowName: "ci", conclusion: "SUCCESS", detailsUrl: f.rows[0]!.detailsUrl + "?check_suite_focus=true" }); },
  "duplicate job with fragment": f => { f.rows.push({ ...f.rows[0]!, name: "test", workflowName: "ci", conclusion: "SUCCESS", detailsUrl: f.rows[0]!.detailsUrl + "#step" }); },
  "another job on title run": f => { f.rows.push({ ...f.rows[1]!, name: "test", detailsUrl: f.rows[1]!.detailsUrl + "0" }); },
  "other workflow": f => { f.entries[0]!.workflowRun.workflow_id++; },
  "gate sharing title workflow": f => { f.entries[2]!.workflowRun.workflow_id = f.entries[0]!.workflowRun.workflow_id; },
  "invalid gate workflow": f => { f.entries[2]!.workflowRun.workflow_id = 0; },
  "other app": f => { f.entries[1]!.check.app.id++; },
  "other suite": f => { f.entries[0]!.check.check_suite.id++; },
  "forged details": f => { f.rows[0]!.detailsUrl += "?extra"; },
  "forged check": f => { f.entries[0]!.job.check_run_url += "1"; },
  "partial history": f => { f.history.workflow_runs.pop(); },
  "duplicate run": f => { f.history.workflow_runs[0] = f.history.workflow_runs[1]!; },
  "extra run": f => { f.history.total_count++; f.history.workflow_runs.push(f.entries[2]!.workflowRun); },
  "pagination": f => { f.drift.link = true; },
  "rerun": f => { f.entries[1]!.workflowRun.run_attempt++; },
  "nonconsecutive runs": f => { f.entries[1]!.workflowRun.run_number++; },
  "reversed runs": f => { f.entries[0]!.workflowRun.run_number += 2; },
  "job starts after completion": f => { f.entries[1]!.job.started_at = "2026-01-01T00:00:30Z"; },
  "check starts before creation": f => { f.entries[0]!.check.started_at = f.rows[0]!.startedAt = "2026-01-01T00:00:01Z"; },
  "inconsistent rollup start": f => { f.rows[1]!.startedAt = f.rows[0]!.startedAt; },
  "stale replacement": f => { f.entries[1]!.workflowRun.created_at = f.rows[0]!.completedAt; },
  "wrong head": f => { f.entries[0]!.check.head_sha = OTHER; },
  "wrong PR": f => { f.pull.number++; },
  "wrong branch": f => { f.pull.head.ref = "elsewhere"; },
  "other repository": f => { f.entries[1]!.workflowRun.head_repository = { id: 43, full_name: "other/repo" }; },
  "missing association": f => { f.entries[1]!.check.pull_requests = []; },
  "job failure": f => { f.entries[1]!.job.conclusion = "failure"; },
  "skipped gate": f => { f.rows[2]!.conclusion = "SKIPPED"; },
  "failed gate check": f => { f.entries[2]!.check.conclusion = "failure"; },
  "new head": f => { f.drift.list = true; },
  "new run": f => { f.drift.history = true; },
  "unreadable job": f => { f.responses.delete("actions/runs/100/jobs?filter=all&per_page=100"); },
  "pending title": f => { f.rows[1]!.status = "IN_PROGRESS"; },
  "missing title": f => { f.rows.splice(1, 1); },
  "another cancellation": f => { f.rows.push({ ...f.rows[0]!, name: "test" }); },
  "failed status": f => { const rows: unknown[] = f.rows; rows.push(pixel("FAILURE")); },
};
for (const [reason, change] of Object.entries(changes)) {
  test("title cancellation still refuses on " + reason, () => {
    for (const later of [false, true]) {
      for (const secondary of [task, operation]) {
        const fixture = titleHistory("feature", later, [priority, secondary]);
        change(fixture);
        expect(fixture.run).toThrow("title: cancelled");
      }
    }
  });
}

test("ordinary successes and unrelated cancellations only read the rollup", () => {
  const success = guard({ ok: true, prs: [pr([green("title")])] });
  success.run();
  expect(success.calls).toHaveLength(1);
  const cancelled = guard({ ok: true, prs: [pr([run("test", "COMPLETED", "CANCELLED")])] });
  expect(cancelled.run).toThrow("test: cancelled");
  expect(cancelled.calls).toHaveLength(1);
});

const laterChanges: typeof changes = {
  "unmatched rollup success": f => { f.history.total_count--; f.history.workflow_runs.pop(); },
  "unmatched history success": f => { f.rows.pop(); },
  "fourth title": f => {
    f.history.total_count++;
    f.history.workflow_runs.push({ ...f.entries[3]!.workflowRun, id: 104, run_number: 13 });
    f.rows.push({ ...f.rows[3]!, detailsUrl: f.rows[3]!.detailsUrl.replace("103/job/203", "104/job/204") });
  },
  "cancelled second": f => { f.entries[0]!.workflowRun.run_number = 11; f.entries[1]!.workflowRun.run_number = 10; },
  "gap": f => { f.entries[3]!.workflowRun.run_number++; },
  "overlap": f => { f.entries[3]!.workflowRun.created_at = f.rows[0]!.completedAt; },
  "simultaneous start": f => { f.entries[3]!.workflowRun.created_at = f.rows[1]!.completedAt; },
  "pending": f => { f.entries[3]!.workflowRun.status = "in_progress"; },
  "failure": f => { f.entries[3]!.job.conclusion = "failure"; },
  "retry": f => { f.entries[3]!.workflowRun.run_attempt++; },
  "duplicate suite": f => { f.entries[3]!.workflowRun.check_suite_id = f.entries[3]!.check.check_suite.id = 301; },
  "duplicate job": f => { f.rows[3]!.detailsUrl = f.rows[3]!.detailsUrl.replace("203", "201"); },
  "duplicate run": f => { f.rows[3]!.detailsUrl = f.rows[3]!.detailsUrl.replace("103", "101"); },
  "wrong workflow": f => { f.entries[3]!.workflowRun.workflow_id++; },
  "false association": f => { f.entries[3]!.check.pull_requests = [{ ...f.pull, number: 432 }]; },
  "wrong app": f => { f.entries[3]!.check.app.id++; },
  "extra job": f => { const { job } = f.entries[3]!; f.responses.set("actions/runs/103/jobs?filter=all&per_page=100", { total_count: 2, jobs: [job, { ...job, id: 204 }] }); },
  "conflicting run URL": f => { f.entries[3]!.workflowRun.html_url = f.entries[1]!.workflowRun.html_url; },
  "conflicting start": f => { f.entries[3]!.job.started_at = f.rows[3]!.completedAt; },
  "ambiguous status": f => { const rows: unknown[] = f.rows; rows.push({ __typename: "StatusContext", context: "title", state: "SUCCESS" }); },
  "changed pull": f => { f.drift.pull = true; },
  "pending unrelated job": f => { f.rows.push({ ...f.rows[2]!, name: "test", status: "IN_PROGRESS", detailsUrl: f.rows[2]!.detailsUrl + "0" }); },
};
for (const [reason, change] of Object.entries(laterChanges)) {
  test("later title evidence refuses on " + reason, () => {
    const fixture = titleHistory("feature", true);
    change(fixture);
    expect(fixture.run).toThrow("title: cancelled");
  });
}
