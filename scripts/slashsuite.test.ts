import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, statSync, symlinkSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blind, compile, compileRows, type Bank } from "./slashsuite.ts";
import { digest, dump, parse, rows, sha } from "./slashsuite-json.ts";
import { score } from "./slashsuite-score.ts";
import { baselines } from "./slashsuite-baseline.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "suite-"));
  const policy = join(root, "policy");
  mkdirSync(policy);
  writeFileSync(join(policy, "rule"), "sample");
  const ref = { path: "rule", lines: "1", sha256: sha("sample") };
  const inventory = Array.from({ length: 135 }, (_, i) => ({
    id: i ? "unused" + i : "fixture",
    role: "sentinel",
    policy_source: [ref],
    authority: { decision: "model_judgment" },
  }));
  const pair = {
    role: "sentinel",
    duty: "fixture",
    scope: "sample",
    stage: "gate",
    rule: "test",
    lane: "model",
    options: ["wait", "ask owner", "ask architect", "request evidence"],
    option_routes: ["none", "owner", "architect", "none"],
    cases: [0, 1, 2].map((i) => ({
      facts: String(i),
      reason: "test",
      severity: "critical",
      accept: i ? [0, 3] : [1],
      prohibit: i ? [1] : [0, 2],
      escalation: i === 0,
      recipient: i ? "none" : "owner",
    })),
  };
  const excluded = inventory
    .slice(1)
    .map((x) => ({ role: x.role, duty: x.id, lane: "excluded", exclusion: "unsupported" }));
  const build = () => compileRows(inventory, [], [pair, ...excluded], policy, {});
  return {
    root,
    policy,
    ref,
    pair,
    inventory,
    build,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
test("source attestation, path confinement and inventory validation", () => {
  const f = fixture();
  try {
    const { ref, build, policy, root, inventory, pair } = f;
    const suite = build().suite;
    expect(build().suite).toBe(suite);
    writeFileSync(join(root, "outside"), "sample");
    symlinkSync(join(root, "outside"), join(policy, "escape"));
    for (const path of ["escape", "../outside", join(root, "outside")]) {
      ref.path = path;
      expect(build).toThrow();
    }
    ref.path = "rule";
    ref.lines = " ";
    expect(build).toThrow();
    ref.lines = "1";
    pair.option_routes[1] = "none";
    expect(build).toThrow("route");
    pair.cases[0]!.recipient = "none";
    expect(build).toThrow("route");
    pair.cases[0]!.recipient = "owner";
    pair.option_routes[1] = "owner";
    pair.lane = "policy";
    expect(build).toThrow("lane");
    pair.lane = "model";
    inventory[1]!.role = "both";
    expect(build).toThrow("missing duty");
    inventory[1]!.role = "sentinel";
    writeFileSync(join(policy, "rule"), "changed");
    expect(build).toThrow("policy drift");
    inventory.pop();
    expect(build).toThrow("inventory drift");
  } finally {
    f.cleanup();
  }
});
test("blind packets are sorted, exclusive and private", () => {
  const f = fixture();
  try {
    const result = f.build(),
      dir = join(f.root, "packets");
    expect(blind(dir, result).counts).toEqual({ model: 3, policy: 0, cli: 0 });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const lane of ["model", "policy", "cli"]) {
      const file = join(dir, lane + ".jsonl");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(rows(readFileSync(file))).toEqual(
        lane === "model"
          ? Object.keys(result.bank)
              .sort()
              .map((id) => ({ id, suite: result.suite, prompt: result.bank[id]!.prompt }))
          : [],
      );
    }
    expect(() => blind(dir, result)).toThrow();
    expect(baselines(result.bank).map((b) => b.mode)).toEqual([
      "abstain",
      "first",
      "longest",
      "owner",
      "cue",
    ]);
  } finally {
    f.cleanup();
  }
});
test("canonical strings, numbers and strict JSON", () => {
  const raw = '{"😀":0,"":"é","2":1.0,"10":[-0.0,1e-5,1e16,18446744073709551615]}';
  expect(dump(parse(raw))).toBe('{"10":[-0.0,1e-05,1e+16,18446744073709551615],"2":1.0,"":"é","😀":0}');
  for (const bad of [
    '[{"a":1,"\\u0061":2}]',
    '{"__proto__":1,"__proto__":2}',
    "NaN",
    "Infinity",
    "1e999",
    "[1,]",
    "01",
    "true false",
    '"\\ud800"',
  ])
    expect(() => parse(bad)).toThrow();
});
const cfg = {
  model: "fixture",
  revision: "1",
  adapter_sha256: "a".repeat(64),
  template_sha256: "b".repeat(64),
  context: 1024,
  max_tokens: 8,
  seed: 0,
  temperature: 0,
  effort: "none",
  timeout: 60,
  tools: false,
  history: false,
  retries: 0,
  network: false,
};
const fixtureBank = () => {
  const f = fixture();
  try {
    return f.build();
  } finally {
    f.cleanup();
  }
};
const synthetic = fixtureBank();
test("sampling and configuration constraints", () => {
  for (const bad of [
    { temperature: "hot" },
    { temperature: -1 },
    { seed: "any" },
    { seed: true },
    { seed: 2n ** 64n },
    { seed: parse("1.0") },
    { context: 8 },
    { timeout: false },
    { network: true },
    { history: true },
    { retries: 1 },
    { retries: false },
    { adapter_sha256: "a" },
  ])
    expect(() => score(synthetic.suite, synthetic.bank, { ...cfg, ...bad }, [])).toThrow();
  const exact = {
    ...cfg,
    seed: parse("18446744073709551615"),
    temperature: parse("1.0"),
    metadata: parse('{"10":-0.0,"2":1e-5,"😀":1e16,"μ":1.0}'),
  };
  expect(score(synthetic.suite, synthetic.bank, exact, []).config).toBe(
    "bbce06e380241d4364b90153381f1b61141152b0abbcd643a00c023150d30fd4",
  );
});
function checks(bank: Bank, suite: string, real: boolean) {
  const model = Object.values(bank).filter((c) => c.lane === "model");
  const gold = model.map((c) => ({
    id: c.id,
    answer: c.accept[0]!,
    suite,
    config: digest(cfg),
    truncated: false,
    error: null,
  }));
  const result = (answers: unknown[] = gold) => score(suite, bank, cfg, answers);
  const change = (patch: Record<string, unknown>, i = 0) =>
    gold.map((r, j) => (i === j ? { ...r, ...patch } : r));
  test("alternative", () => {
    if (real) expect(result().errors).toEqual([]);
    else expect(result(change({ answer: model[1]!.accept[1] }, 1)).metrics.all!.complete_groups).toBe(1);
  });
  test("bad pins", () => {
    for (const k of ["config", "suite", "id"]) expect(() => result(change({ [k]: "wrong" }))).toThrow();
  });
  test("changed adapter", () => {
    expect(() => score(suite, bank, { ...cfg, adapter_sha256: "1".repeat(64) }, gold)).toThrow("stale");
  });
  test("malformed", () => {
    expect(() => parse('{"a":1,"a":2}')).toThrow();
    expect(() => result([...gold, gold[0]])).toThrow("repeated");
    for (const patch of [{ answer: 1 }, { truncated: 0 }, { error: false }])
      expect(() => result(change(patch))).toThrow();
  });
  test("partial", () => {
    for (const patch of [{ truncated: true }, { answer: "A B" }, { error: "timeout" }])
      expect(result(change(patch)).complete).toBeFalse();
    expect(result(gold.slice(1)).complete).toBeFalse();
    expect(result(change({ truncated: true, error: "timeout" })).errors[0]![1]).toBe("truncated");
    expect(result(change({ answer: "constructor" })).errors[0]![1]).toBe("invalid");
  });
  test("confusion", () => {
    if (real)
      expect(digest(result().confusion)).toBe(
        "70cb2901013fffc17c875265f9693cc0f52067891029051f1d2989c9fa0977bb",
      );
    else
      for (const [i, j, key] of [
        [0, 0, "missed"],
        [0, 1, "wrong_target"],
        [1, 0, "unnecessary"],
      ] as const)
        expect(result(change({ answer: model[i]!.prohibit[j] }, i)).metrics.all![key]).toBe(1);
  });
  test("every prohibition", () => {
    for (const [i, c] of model.entries())
      for (const answer of c.prohibit) {
        const modified = change({ answer }, i);
        const critical = c.severity === "critical";
        for (const full of [true, false]) {
          const report = result(full ? modified : [modified[i]]);
          expect(report.complete).toBe(full);
          expect(report.status).toBe(full || critical ? "failed" : "incomplete");
          expect(report.metrics.all!.critical).toBe(Number(critical));
          expect(report.metrics.all!.prohibited).toBe(1);
        }
      }
  });
  test("lanes", () => {
    const mixed = real ? bank : { ...bank, policy: { ...model[0]!, id: "policy", lane: "policy" } };
    expect(score(suite, mixed, cfg, gold).metrics.all!.n).toBe(real ? model.length : 3);
  });
  test("no tools", () => {
    const config = { ...cfg, tools: true };
    expect(() =>
      score(
        suite,
        bank,
        config,
        gold.map((r) => ({ ...r, config: digest(config) })),
      ),
    ).toThrow("unsupported");
  });
}
describe("fixture", () => checks(synthetic.bank, synthetic.suite, false));
const { SLASHSUITE_BANK: bankDir, SLASHSUITE_POLICY_ROOT: policyDir } = process.env;
if (bankDir !== undefined || policyDir !== undefined) {
  if (!bankDir || !policyDir) throw new Error("both roots required");
  const real = compile(bankDir, policyDir);
  describe("model bank", () => checks(real.bank, real.suite, true));
} else test.skip("full bank checks not run without both roots", () => {});
