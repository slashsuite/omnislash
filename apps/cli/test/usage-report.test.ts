import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUsageReport } from "../../../platform/cli-coord/src/usage-report.ts";
import { formatUsageReport } from "../../../platform/cli-coord/src/usage-report-text.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const command = ["usage", "report", "--synthetic"];
const json = [...command, "--json"];
const midnight = Date.parse("2026-06-08T00:00:00+02:00");
const observedAtMs = midnight + 5000;
const empty = { observedAtMs, observations: [], attributionFacts: [], rates: [] };
const row = {
  provider: "codex", model: "sample", responseId: "PRIVATE", timestampMs: midnight,
  machineId: "west", sessionId: "PRIVATE.session", turnId: "PRIVATE.turn",
  uncachedInputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: null,
};
const fact = {
  eventId: "PRIVATE.event", provider: "codex", scope: { responseId: row.responseId }, confidence: "verified",
  source: "card", project: "demo", ticket: "alpha", role: "author", stage: "writing", runId: "PRIVATE.run",
  pr: { repo: "demo/app", number: 7, head: "a".repeat(40) },
};
const rate = {
  provider: "codex", model: "sample", category: "input", source: "sample", version: "one",
  effectiveFromMs: 0, effectiveUntilMs: observedAtMs, usdPerMillion: "0.000001",
} as const;

function invoke(args: string[], input: unknown = "", setup = "", api = false, plugin = false) {
  const home = mkdtempSync(join(tmpdir(), "preview-"));
  homes.push(home);
  const path = (name: string) => join(home, name);
  mkdirSync(path(".omnibus"));
  writeFileSync(path(".omnibus/t3-mcp-credential.json"), "PRIVATE");
  writeFileSync(path("poison"), "PRIVATE");
  writeFileSync(path("preload.ts"), `
    globalThis.fetch = () => { require("node:fs").writeFileSync("contact", "PRIVATE"); throw Error("PRIVATE"); };
    ${setup}
  `);
  writeFileSync(path("plugins.json"), JSON.stringify({ plugins: [path("fixture.ts")] }));
  writeFileSync(path("fixture.ts"), `
    require("node:fs").writeFileSync("loaded", "yes");
    export default { apiVersion: 1, name: "fixture", commands: { demo: {
      help: { summary: "Demo", usage: ["demo"] }, flags: { synthetic: { type: "string" } },
      handler(ctx) { console.log(ctx.flags.synthetic, ...ctx.args); }
    } } };
  `);
  const result = Bun.spawnSync([process.execPath, "--preload", path("preload.ts"), join(import.meta.dir, "../src/index.ts"), ...args], {
    cwd: home,
    env: {
      HOME: home, XDG_CONFIG_HOME: home, OB_PLUGINS_FILE: path("plugins.json"),
      OMNISLASH_DB: path("absent.db"), OB_USAGE_TRANSCRIPTS: path("poison"), OB_USAGE_T3_CACHE: path("poison"),
      ...(api && { OMNISLASH_API: "http://127.0.0.1:1" }),
    },
    stdin: input instanceof Uint8Array ? input : Buffer.from(typeof input === "string" ? input : JSON.stringify(input)),
  });
  if (!plugin) {
    for (const name of ["contact", "loaded", ".omnislash", "absent.db"]) expect(existsSync(path(name))).toBe(false);
  } else {
    expect(existsSync(path(".omnislash/t3-mcp-credential.json"))).toBe(true);
  }
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test("both offline modes render one reconciled snapshot and preserve whole-input diagnostics", () => {
  const yesterday = midnight - 1;
  const observations = [
    row, { ...row, machineId: "east" },
    { ...row, provider: "claude", timestampMs: yesterday, uncachedInputTokens: 0 },
    { ...row, provider: "antigravity", timestampMs: 0 },
    { ...row, responseId: "excluded", timestampMs: observedAtMs },
    { ...row, responseId: "bad" }, { ...row, responseId: "bad", outputTokens: -1 },
    { ...row, responseId: "fraction", cachedInputTokens: 0.5 }, { ...row, provider: "other" },
  ];
  const attributionFacts = [
    fact, { ...fact, eventId: "second", ticket: "beta", stage: "testing", pr: { ...fact.pr, head: "b".repeat(40) } },
    { ...fact, eventId: "missing", scope: { responseId: "absent" } },
    { ...fact, eventId: "guess", confidence: "inferred", ticket: "PRIVATE", provider: "claude" },
  ];
  const rates = (["input", "cacheRead", "cacheWrite", "output"] as const).flatMap(category => [
    { ...rate, category }, { ...rate, category, provider: "claude" as const },
  ]);
  const snapshot = { observedAtMs, observations, attributionFacts, rates };
  const direct = buildUsageReport(observedAtMs, observations, attributionFacts, rates);
  const expected = { synthetic: true, ...direct };
  const result = invoke(json, snapshot);
  expect(result).toEqual({ code: 0, err: "", out: JSON.stringify(expected) + "\n" });
  expect(invoke(["--json", ...command], snapshot, "", true)).toEqual(result);
  expect(invoke(["usage", "--json", "report", "--synthetic"], {
    ...snapshot, observations: observations.toReversed(), attributionFacts: attributionFacts.toReversed(), rates: rates.toReversed(),
  })).toEqual(result);
  const human = invoke(command, snapshot);
  expect(human).toEqual({ code: 0, err: "", out: "Synthetic usage preview only\n" + formatUsageReport(direct) + "\n" });
  expect(human.out + result.out).not.toContain("PRIVATE");
  expect(JSON.parse(result.out)).toMatchObject({
    collectionFreshness: "unknown", collectionCompleteness: "unknown",
    diagnostics: { invalidObservationCount: 3, conflictingKeyCount: 2, unmatchedAttributionEventCount: 1 },
    today: { startMs: midnight, endExclusiveMs: observedAtMs, shared: { requestCount: 1, totalUsd: "0.000000000001" } },
    lifetime: { groupedViewsAdditive: false, all: { requestCount: 3 } },
  });
  expect(direct.today.prs[0]?.heads).toHaveLength(2);
  expect(direct.today.lifecycle).toHaveLength(2);
  expect(direct.completeDays).toHaveLength(7);
  expect(direct.completeDays.at(-1)?.all.uncachedInputTokens.known).toBe(0);
  expect(direct.completeDays.at(-1)?.all.requestCount).toBe(1);
  expect(direct.completeDays.at(-1)?.all.totalUsd).toBe("0");
  expect(direct.completeDays[0]?.all).toMatchObject({ requestCount: 0, totalUsd: null });
});

test("large piped JSON drains with missing and ambiguous rate evidence", () => {
  const observations = Array.from({ length: 256 }, (_, i) => ({ ...row, responseId: "PRIVATE" + i }));
  const result = invoke(json, { ...empty, observations, rates: [rate, { ...rate, version: "two" }] });
  expect(result.out.length).toBeGreaterThan(128 * 1024);
  expect(result.out).not.toContain("PRIVATE");
  const report = JSON.parse(result.out);
  expect(report.lifetime.rows).toHaveLength(256);
  expect(report.today.rows[0].price.categories).toMatchObject({ input: { status: "ambiguous-rate" }, output: { status: "missing-rate" } });
});

test("the guide example runs in both formats", () => {
  const sample = readFileSync(join(import.meta.dir, "../docs/guide.md"), "utf8").split("cat > sample.json <<'JSON'\n")[1]!.split("\nJSON\n")[0]!;
  expect(JSON.parse(invoke(json, sample).out).lifetime.all.requestCount).toBe(1);
  expect(invoke(command, sample).out).toStartWith("Synthetic usage preview only\n");
});

const noRead = 'process.stdin[Symbol.asyncIterator] = () => { throw Error("PRIVATE"); };';
test("help and rejected arguments never read stdin or fall through to day", () => {
  const help = invoke(["help", "usage", "report"], "", noRead);
  expect(help.code).toBe(0);
  expect(help.out).toContain("Never use private or live data");
  expect(invoke(["usage", "report", "--help"], "", noRead)).toEqual(help);
  for (const args of [["usage", "report"], [...command, "PRIVATE"], [...json, "--json"], [...command, "--synthetic"],
    [...command, "--quiet"], ["--db", "PRIVATE", ...command], [...command, "--PRIVATE"], [...command, "--"]]) {
    expect(invoke(args, "", noRead)).toEqual({ code: 2, out: "", err: "error: usage: ob usage report --synthetic [--json] < sample.json\n" });
  }
  expect(invoke(json, "", noRead)).toEqual({ code: 1, out: "", err: "error: Cannot read synthetic snapshot.\n" });
  expect(invoke(json, empty, 'Object.defineProperty(process.stdin, "isTTY", {value:true});')).toEqual({
    code: 2, out: "", err: "error: Pipe a synthetic snapshot on stdin.\n",
  });
});

test("other built-ins reject the flag while plugins retain their own type, values and terminator", () => {
  for (const args of [["list"], ["usage", "day"]]) {
    const result = invoke([...args, "--synthetic"], "", "", false, true);
    expect(result.code).toBe(2);
    expect(result.err).toContain("Unknown option '--synthetic'");
  }
  const help = invoke(["help", "list", "--synthetic", "PRIVATE"], "", "", false, true);
  expect(help.code).toBe(2);
  expect(help.err).toContain("Unknown option '--synthetic'");
  const result = invoke(["demo", "--synthetic", "usage", "report", "--", "--synthetic"], "", "", true, true);
  expect(result.out).toBe("usage report --synthetic\n");
});

function reject(value: unknown) {
  expect(invoke(json, value)).toEqual({ code: 2, out: "", err: "error: Invalid synthetic snapshot.\n" });
}

test("strict bytes, single object, unique decoded keys and bounded containers", () => {
  const raw = JSON.stringify(empty);
  for (const value of ["", "PRIVATE", "[]", "{}", raw + raw, raw.padEnd(262145), Buffer.from([0xff]),
    '{"rates":[],' + raw.slice(1), raw.replace('"rates"', '"ra\\u0074es":[],"rates"'),
    JSON.stringify({ ...empty, observations: [row] }).replace('"model"', '"model":"PRIVATE","model"'),
    '{"__proto__":{},' + raw.slice(1)]) reject(value);
  expect(invoke(json, raw.padEnd(262144)).code).toBe(0);
});

test("depth 16 reaches JSON.parse, depth 17 stops before schema validation", () => {
  const probe = `
    const parse = JSON.parse;
    JSON.parse = (text, ...args) => {
      if (text.startsWith("[".repeat(16))) process.stderr.write("parsed\\n");
      return parse(text, ...args);
    };
  `;
  for (const depth of [16, 17]) {
    const result = invoke(json, "[".repeat(depth) + "]".repeat(depth), probe);
    expect(result).toEqual({
      code: 2, out: "", err: (depth === 16 ? "parsed\n" : "") + "error: Invalid synthetic snapshot.\n",
    });
  }
});

test("all three arrays are required and bounded", () => {
  for (const [key, item] of Object.entries({ observations: row, rates: rate, attributionFacts: fact })) {
    reject({ ...empty, [key]: {} });
    reject({ ...empty, [key]: Array(257).fill(item) });
  }
});

test("structural errors reject the whole snapshot", () => {
  for (const value of [null, [], { ...row, model: undefined }, { ...row, outputTokens: "1" }, { ...row, sessionId: 1 },
    { ...row, machineId: "" }, { ...row, provider: "a".repeat(129) }, { ...row, turnId: "PRIVATE text" },
    { ...row, raw: "PRIVATE" }, { ...row, timestampMs: "1" }]) reject({ ...empty, observations: [value] });
});

test("unsafe subtotals and invalid cutoffs fail safely", () => {
  reject({ ...empty, observations: [row, { ...row, responseId: "overflow", uncachedInputTokens: Number.MAX_SAFE_INTEGER }] });
  for (const cutoff of [0, observedAtMs + 0.5, Date.UTC(2100, 0, 1)]) reject({ ...empty, observedAtMs: cutoff });
});

test("all attribution facts are checked even with no selected observations", () => {
  for (const value of [{ ...fact, confidence: "maybe" }, { ...fact, source: "PRIVATE note" },
    { ...fact, scope: { ...fact.scope, payload: "PRIVATE" } }, { ...fact, pr: { ...fact.pr, constructor: "PRIVATE" } },
    { ...fact, pr: { ...fact.pr, number: "7" } }]) reject({ ...empty, attributionFacts: [value] });
  reject({ ...empty, attributionFacts: [fact, { ...fact, ticket: "other" }] });
});

test("rates are checked even without selected observations", () => {
  for (const value of [{ ...rate, extra: "PRIVATE" }, { ...rate, effectiveUntilMs: 0 }, { ...rate, usdPerMillion: 1 },
    { ...rate, usdPerMillion: "1.0000001" }, { ...rate, usdPerMillion: "1".repeat(19) }]) reject({ ...empty, rates: [value] });
  reject({ ...empty, observations: [{ ...row, timestampMs: observedAtMs }], rates: [{ ...rate, category: "PRIVATE" }] });
});
