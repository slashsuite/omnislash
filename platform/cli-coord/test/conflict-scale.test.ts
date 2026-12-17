import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Sh } from "../src/commands/spinoff.ts";
import { findBranchConflicts } from "../src/spinoff-conflicts.ts";

test("250 synthetic heads reuse pair and landing results until reconciliation", async () => {
  const repo = mkdtempSync(join(tmpdir(), "conflict-scale-"));
  const rows = Array.from({ length: 250 }, (_, id) => ({
    id, repo, branch: String(id), status: "launched", ticket_ref: String(id), item_id: null, worktree: repo,
  }));
  const heads = rows.map(r => String(r.id).padStart(40, "0"));
  const main = "f".repeat(40);
  let calls: Record<string, number> = {};
  const sh: Sh = (cmd) => {
    const op = cmd[3]!;
    const last = cmd.at(-1)!;
    const name = op === "merge-tree" ? cmd.includes("--name-only") ? "pairMerge" : "landingMerge"
      : op === "merge-base" ? cmd.includes("--all") ? "pairBase" : "ancestor" : op;
    calls[name] = (calls[name] ?? 0) + 1;
    const result = (out = "", code = 0) => ({ out, code, ok: !code, err: "" });
    switch (name) {
      case "fetch": return result();
      case "rev-parse":
        if (last === "--git-common-dir") return result(repo);
        if (last.endsWith("^{tree}")) return result(main + "\ntree");
        return result(heads[Number(last.split("/").at(-1)!.split("^")[0])]);
      case "ancestor": return result("", 1);
      case "landingMerge": return result("new-tree");
      case "diff": return result("A\0" + (cmd.at(-2) === pushed ? heads[1] : cmd.at(-2)) + "\0");
      case "pairBase": return result(main);
      case "pairMerge": return cmd.at(-2) === pushed && last === heads[1] ? result("tree\nshared\n\n", 1) : result("tree");
      default: throw Error(cmd.join(" "));
    }
  };
  const pushed = "a".repeat(40);
  async function tick(phase: string, now: number, misses: number) {
    calls = {};
    const start = performance.now();
    const check = await findBranchConflicts(rows, { sh, repoPath: () => repo, nowMs: () => now });
    const elapsedMs = performance.now() - start;
    const expected = heads[0] === pushed ? [[0, 1, ["shared"]]] : [];
    const actual = check.conflicts.map(c => [c.a.row, c.b.row, c.files]);
    const pairMisses = (calls.pairBase ?? 0) + (calls.pairMerge ?? 0);
    const landingMisses = calls.landingMerge ?? 0;
    console.log(JSON.stringify({ phase, elapsedMs, headCount: rows.length, calls, pairHits: 31125 - pairMisses, pairMisses,
      landingHits: 250 - landingMisses, landingMisses, missedEvents: expected.length - actual.length }));
    expect(check.warnings).toEqual([]);
    expect(actual).toEqual(expected);
    expect(pairMisses).toBe(misses);
    expect(landingMisses).toBe(misses === 31125 ? 250 : misses ? 1 : 0);
    expect(calls.diff ?? 0).toBe(landingMisses);
    expect(calls.pairMerge ?? 0).toBe(misses === 249 ? 1 : misses);
  }
  try {
    await tick("cold", 0, 31125);
    await tick("unchanged", 1, 0);
    heads[0] = pushed;
    await tick("singlePush", 2, 249);
    await tick("reconciliation", 3600000, 31125);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
