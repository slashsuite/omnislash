import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageControl } from "../../cli-coord/src/usage-control.ts";

const sinceDay = "2024-02-29";
const untilDay = "2024-03-01";
const range = ["--since", sinceDay, "--until", untilDay];
const model = "test\n\u001b[31m\u009b";
function counts(n: number) {
  return { uncachedInputTokens: n, cachedInputTokens: 2 * n, cacheCreationTokens: 3 * n, outputTokens: 4 * n, reasoningTokens: n };
}
const bucket = {
  day: sinceDay, provider: "codex", model, records: 1, totals: counts(1),
  costSource: "modelPriced", unpricedRecords: 0, categoryCostUsd: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 },
};
const snapshot = {
  contractVersion: 6, timeZone: "UTC", sinceDay, untilDay, readAt: "2024-03-02T00:00:00Z",
  sources: [{ status: "ok", skippedFiles: 1, malformedRecords: 0, path: "source-canary" }],
  buckets: [
    { ...bucket, provider: "claude", day: untilDay }, bucket,
    { ...bucket, provider: "antigravity" }, { ...bucket, costSource: "unknown", unpricedRecords: 1 },
  ],
  totals: counts(4), totalTokens: 40,
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "usage-control-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
function fake(body: string) {
  writeFileSync(join(dir, "t3"), `#!/bin/sh
printf '<%s>' "$@" >> "$PATH/calls"
${body}
`, { mode: 0o700 });
}
const emit = (data: unknown) => `printf '%s' '${JSON.stringify(data)}'`;
const cli = join(import.meta.dir, "../../../apps/cli/src");
function run(...args: string[]) {
  const preload = join(dir, "timeout.ts");
  const options = existsSync(preload) ? ["--preload", preload] : [];
  const result = Bun.spawnSync([process.execPath, ...options, "index.ts", "usage", "control", ...args], {
    cwd: cli,
    env: {
      HOME: dir, PATH: dir, OMNISLASH_STORE: "sqlite", OMNISLASH_DB: ":memory:", OMNISLASH_DB_CREATE: "1",
      OMNISLASH_API_URL_FILE: join(dir, "none"), OMNISLASH_ROLE_API_URL_FILE: join(dir, "none"), OB_REMOTE: "0",
    },
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}
const calls = () => readFileSync(join(dir, "calls"), "utf8");

test("one local invocation and exactly the parsed groups in JSON", () => {
  fake(emit(snapshot));
  const result = run(...range, "--json");
  expect(calls()).toBe("<usage><tokens><--since><2024-02-29><--until><2024-03-01>");
  const report = parseUsageControl(snapshot, { machine: hostname(), sinceDay, untilDay });
  expect(result).toEqual({ code: 0, err: "", out: JSON.stringify(report) + "\n" });
});

test("text shows split pricing, escaped labels and coverage limits", () => {
  fake(emit(snapshot));
  const { code, out, err } = run(...range);
  expect(code).toBe(0);
  expect(err).toBe("");
  for (const part of [
    hostname(), "2024-02-29 to 2024-03-01 (inclusive UTC)", snapshot.readAt, "sourcesComplete false", "totalTokens 40",
    "antigravity", "claude", 'codex  "test\\n\\u001b[31m\\u009b"  records 2',
    "uncached input 2  cached input 4  cache creation 6  output 8  reasoning 2",
    "input 1  cache read 2  cache write 3  output 4", "unpriced records 1  total USD unknown", "total USD 10",
    "zero usage", "API equivalents", "Subscription", "Output includes reasoning",
  ]) expect(out).toContain(part);
  expect(out).not.toContain("source-canary");
});

test("an empty single day does not imply zero coverage or usage", () => {
  fake(emit({ ...snapshot, untilDay: sinceDay, buckets: [], totals: counts(0), totalTokens: 0, sources: [] }));
  const result = run("--since", sinceDay, "--until", sinceDay);
  expect(result.code).toBe(0);
  expect(result.out).toContain("No groups reported");
  expect(result.out).toContain("never establish zero usage");
});

test("rejects invalid dates and day-only options before spawning", () => {
  fake("exit 1");
  for (const args of [
    [], range.slice(0, 2), range.slice(2), [...range, "extra"], [...range, "--compare"], [...range, "--limit", "1"],
    ...["2023-02-29", "2024-2-29", "2024-02-29T00:00:00Z", "2024-03-02"].map(day => ["--since", day, "--until", untilDay]),
  ]) expect(run(...args).code).toBe(2);
  expect(existsSync(join(dir, "calls"))).toBe(false);
});

test("process and snapshot failures have one fixed error and no partial output or retries", () => {
  const failure = run(...range);
  expect(failure).toEqual({ code: 1, out: "", err: "error: Could not read local T3 usage control.\n" });
  const valid = emit(snapshot);
  const cases = [
    `${valid}; echo stderr-canary >&2`, `${valid}; exit 1`, `${valid}; kill -KILL $$`,
    "echo source-canary", emit({ ...snapshot, contractVersion: 5 }), emit({ ...snapshot, sinceDay: untilDay }),
    valid.replace("source-canary", "'$(printf '\\377')'"), `${valid}; printf '%16777216s' ' '`,
  ];
  for (const body of cases) {
    fake(body);
    expect(run(...range, "--json")).toEqual(failure);
  }
  expect(calls().match(/<usage>/g)).toHaveLength(cases.length);
});

test("timeout discards even a valid report", () => {
  writeFileSync(join(dir, "timeout.ts"), `
    const spawn = Bun.spawnSync;
    Bun.spawnSync = (cmd, options) => {
      if (cmd[0] !== "t3") return spawn(cmd, options);
      if (options.timeout !== 30000) process.exit(3);
      return spawn(cmd, { ...options, timeout: 50 });
    };
  `);
  fake(`${emit(snapshot)}; exec /bin/sleep 2`);
  expect(run(...range)).toEqual({ code: 1, out: "", err: "error: Could not read local T3 usage control.\n" });
  expect(calls()).toContain("<usage><tokens>");
});
