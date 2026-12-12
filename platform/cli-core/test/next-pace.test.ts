// `ob next` while weekly usage is more than 10 points ahead of the weekday share of the week gone: one line first,
// then only critical, urgent, flake and high by effective priority. Above 98% the critical-only line wins.
// In-process against fresh SQLite databases and usage-cache fixtures (`OB_USAGE_T3_CACHE`).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../../apps/cli/src/db.ts";
import { freshDbPath, runCli, addProject } from "../../../apps/cli/test/helpers.ts";
import { resetUsageUnknownWarning } from "../../../apps/cli/src/usage-gate.ts";

const cleanup: Array<() => void> = [];
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.OB_USAGE_T3_CACHE;
  resetUsageUnknownWarning();
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  if (saved === undefined) delete process.env.OB_USAGE_T3_CACHE;
  else process.env.OB_USAGE_T3_CACHE = saved;
});

const MINUTE = 60_000;

/** `ahead`: the reset a week out less a minute, so almost none of the week is gone; otherwise a minute out. */
function cache(usedPercent: number, ahead: boolean): void {
  const dir = mkdtempSync(join(tmpdir(), "ob-next-pace-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "claudeAgent.json");
  const now = Date.now();
  const resetsAt = new Date(now + (ahead ? 7 * 24 * 60 * MINUTE - MINUTE : MINUTE)).toISOString();
  writeFileSync(file, JSON.stringify({ usageLimits: { checkedAt: new Date(now - MINUTE).toISOString(), windows: [{ id: "seven_day", usedPercent, resetsAt, windowDurationMins: 10080 }] } }));
  process.env.OB_USAGE_T3_CACHE = file;
}

async function seeded(): Promise<string> {
  const dbPath = freshDbPath();
  openDb(dbPath, { create: true }).close();
  await addProject((a) => runCli(dbPath, a), "acme", "--kind", "side");
  await addProject((a) => runCli(dbPath, a), "focus", "--kind", "side");
  for (const p of ["critical", "urgent", "flake", "high", "medium", "low"]) {
    expect((await runCli(dbPath, ["add", `item ${p}`, "--project", "acme", "--priority", p])).code).toBe(0);
  }
  // No priority of its own, in the focus project: a derived high.
  expect((await runCli(dbPath, ["add", "item derived", "--project", "focus"])).code).toBe(0);
  expect((await runCli(dbPath, ["focus", "focus"])).code).toBe(0);
  return dbPath;
}

type Row = { title: string; effective_priority: string };
const LINE = /^Weekly Claude usage is \d+ points ahead of the week \(50% used, \d+% gone, resets (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d\): high and above only\.$/;

describe("ob next while ahead of the week", () => {
  test("the line goes first, then only high and above, a derived high included", async () => {
    cache(50, true);
    const dbPath = await seeded();
    const r = await runCli(dbPath, ["next"]);
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[0]).toMatch(LINE);
    for (const kept of ["item critical", "item urgent", "item flake", "item high", "item derived"]) expect(r.out).toContain(kept);
    expect(r.out).not.toContain("item medium");
    expect(r.out).not.toContain("item low");
  });

  test("--json stays valid JSON, with the line on stderr", async () => {
    cache(50, true);
    const dbPath = await seeded();
    const r = await runCli(dbPath, ["next", "--json"]);
    const list = JSON.parse(r.out) as Row[];
    expect(new Set(list.map((x) => x.effective_priority))).toEqual(new Set(["critical", "urgent", "flake", "high"]));
    expect(r.err.split("\n").some((l) => LINE.test(l))).toBe(true);
  });

  test("not ahead: the whole list and no line", async () => {
    cache(50, false);
    const dbPath = await seeded();
    const r = await runCli(dbPath, ["next", "--json"]);
    expect((JSON.parse(r.out) as Row[]).map((x) => x.title)).toContain("item medium");
    expect(r.err).not.toContain("points ahead");
  });

  test("above 98% the critical-only line wins", async () => {
    cache(99, true);
    const dbPath = await seeded();
    const r = await runCli(dbPath, ["next", "--json"]);
    expect((JSON.parse(r.out) as Row[]).map((x) => x.title)).toEqual(["item critical"]);
    expect(r.err).toContain("critical only.");
    expect(r.err).not.toContain("points ahead");
  });
});
