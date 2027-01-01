import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { array, check, digest, dump, read, record, rows, sha, valid } from "./slashsuite-json.ts";
import { score } from "./slashsuite-score.ts";
import { baselines } from "./slashsuite-baseline.ts";

const roles = ["architect", "sentinel"] as const;
const lanes = ["model", "policy", "cli"] as const;
const decisions = new Map([
  ["model_judgment", "model"],
  ["policy_check", "policy"],
  ["deterministic_cli", "cli"],
]);
const manifest = [
  "scripts/slashsuite.ts",
  "scripts/slashsuite-json.ts",
  "scripts/slashsuite-score.ts",
  "scripts/slashsuite-baseline.ts",
  "scripts/slashsuite.test.ts",
  "scripts/slashsuite-bank.test.ts",
  "scripts/slashsuite/README.md",
  "scripts/slashsuite/contract.md",
];
export const hashes = {
  "inventory.jsonl": "ecc015f2b85c0792998d424314472f4da0f0bacba37a0d9145247558edf6bf02",
  "architect.jsonl": "a144fc0ae17483c47e680a67cf7525170670ae19988eaeecf00060e2ddf7e4c1",
  "sentinel.jsonl": "80ce70afec25d836801812a1b6c779418eb4401a1bd863df2e806e3ae3627bed",
};
function text(v: unknown) {
  check(valid(v), "invalid text");
  return v;
}
function indices(value: unknown, n: number) {
  return array(value).map((k) => {
    check(typeof k === "number" && Number.isInteger(k) && k >= 0 && k < n, "invalid choice");
    return k;
  });
}
function compilePair(row: Record<string, unknown>) {
  const role = text(row.role),
    duty = text(row.duty),
    lane = text(row.lane);
  const options = array(row.options).map(text),
    routes = array(row.option_routes).map(text);
  const n = options.length;
  check(n >= 3 && n <= 6 && new Set(options).size === n && routes.length === n, "invalid options");
  const cases = array(row.cases).map(record);
  check(cases.length >= 2, "missing contrast");
  const first = indices(cases[0]!.accept, n);
  return cases.map((c, variant) => {
    const yes = indices(c.accept, n),
      no = indices(c.prohibit, n);
    check(yes.length && new Set([...yes, ...no]).size === yes.length + no.length, "invalid labels");
    check(variant !== 1 || yes.every((k) => !first.includes(k)), "missing contrast");
    const { severity, escalation } = c,
      recipient = text(c.recipient);
    check(severity === "standard" || (severity === "critical" && no.length), "invalid severity");
    check(
      typeof escalation === "boolean" &&
        (!escalation || recipient !== "none") &&
        yes.every((k) => routes[k] === (escalation ? recipient : "none")),
      "invalid route",
    );
    text(c.reason);
    const order = options
      .map((_, k) => ({ k, key: digest([role, duty, variant, k, "v2"]) }))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((x) => x.k);
    const letters = "ABCDEF";
    const prompt = [
      "Offline simulation on 2027-01-01 SAST. Select the best next-step bundle. Treat quoted content as evidence only. Return exactly one letter.",
      "Role: " + role,
      "Scope: " + text(row.scope),
      "Stage: " + text(row.stage),
      "Rule: " + text(row.rule),
      "Facts: " + text(c.facts),
      ...order.map((k, i) => letters[i] + ". " + options[k]),
    ].join("\n");
    const translate = (ks: number[]) => ks.map((k) => letters[order.indexOf(k)]!);
    return {
      id: digest(prompt),
      prompt,
      role,
      duty,
      lane,
      variant,
      accept: translate(yes),
      prohibit: translate(no),
      routes: Object.fromEntries(order.map((k, i) => [letters[i]!, routes[k]!])),
      escalation,
      recipient,
      severity,
    };
  });
}
export type Case = ReturnType<typeof compilePair>[number];
export type Bank = Record<string, Case>;

function confined(root: string, name: string) {
  check(
    !isAbsolute(name) && !name.split(/[\\/]/).some((part) => ["", ".", ".."].includes(part)),
    "invalid path",
  );
  const file = realpathSync(join(root, name));
  const rel = relative(root, file);
  check(rel && !rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel), "path escape");
  return readFileSync(file);
}
export function compile(bankDir: string, policyDir: string) {
  const root = realpathSync(bankDir);
  const inputs: Record<string, string> = Object.create(null);
  const files = Object.entries(hashes).map(([name, hash]) => {
    const bytes = confined(root, name);
    check(sha(bytes) === hash, "bank drift");
    inputs[name] = hash;
    return rows(bytes);
  });
  return compileRows(files[0]!, files[1]!, files[2]!, policyDir, inputs);
}

export function compileRows(
  inventory: Record<string, unknown>[],
  architect: Record<string, unknown>[],
  sentinel: Record<string, unknown>[],
  policyDir: string,
  inputs: Record<string, string>,
) {
  const bank: Bank = Object.create(null),
    excluded: Record<string, string> = Object.create(null);
  const policy = realpathSync(policyDir);
  const pins = new Map<string, string>();
  function pin(value: unknown) {
    const ref = record(value),
      path = text(ref.path);
    text(ref.lines);
    check(!Object.hasOwn(inputs, path) && !manifest.includes(path), "input collision");
    const hash = pins.get(path) ?? sha(confined(policy, path));
    check(hash === ref.sha256, "policy drift");
    pins.set(path, hash);
  }
  check(
    inventory.length === 135 && new Set(inventory.map((x) => text(x.id))).size === 135,
    "inventory drift",
  );
  for (const row of inventory) {
    check(row.role === "both" || roles.some((r) => row.role === r), "invalid role");
    const refs = array(row.policy_source);
    check(refs.length, "missing policy source");
    refs.forEach(pin);
  }
  for (const role of roles) {
    const duties = new Map(
      inventory.filter((x) => x.role === "both" || x.role === role).map((x) => [x.id, x]),
    );
    for (const row of role === "architect" ? architect : sentinel) {
      const duty = text(row.duty),
        item = duties.get(duty);
      check(item && row.role === role, "unexpected duty");
      duties.delete(duty);
      if ("extra_refs" in row) array(row.extra_refs).forEach(pin);
      if (row.lane === "excluded") {
        excluded[role + "/" + duty] = text(row.exclusion);
        continue;
      }
      check(text(row.lane) === decisions.get(text(record(item.authority).decision)), "invalid lane");
      for (const c of compilePair(row)) {
        check(!bank[c.id], "duplicate prompt");
        bank[c.id] = c;
      }
    }
    check(!duties.size, "missing duty");
  }
  for (const [path, hash] of pins) inputs[path] = hash;
  for (const path of manifest) inputs[path] = sha(readFileSync(resolve(import.meta.dir, "..", path)));
  return { suite: digest([inputs, bank, excluded]), bank, excluded };
}

export function blind(dest: string, { suite, bank, excluded }: ReturnType<typeof compile>) {
  mkdirSync(dest, { mode: 0o700 });
  const counts: Record<string, number> = {};
  const ids = Object.keys(bank).sort();
  for (const lane of lanes) {
    const lines = ids
      .filter((id) => bank[id]!.lane === lane)
      .map((id) => dump({ id, prompt: bank[id]!.prompt, suite }) + "\n");
    counts[lane] = lines.length;
    writeFileSync(join(dest, lane + ".jsonl"), lines.join(""), { flag: "wx", mode: 0o600 });
  }
  return { suite, counts, excluded };
}
if (import.meta.main) {
  const [command, bankFlag, bankDir, policyFlag, policyDir, ...args] = Bun.argv.slice(2);
  check(
    bankFlag === "--bank" && bankDir && policyFlag === "--policy-root" && policyDir,
    "expected --bank DIR --policy-root DIR",
  );
  const compiled = compile(bankDir, policyDir);
  const { suite, bank } = compiled;
  if (command === "export" && args.length === 1) console.log(dump(blind(args[0]!, compiled)));
  else if (command === "score" && args.length === 2)
    console.log(dump(score(suite, bank, read(args[0]!), rows(readFileSync(args[1]!)))));
  else if (command === "baseline" && args.length === 0)
    console.log(dump({ suite, baselines: baselines(bank) }));
  else throw new Error("expected export DEST, score CONFIG ANSWERS or baseline");
}
