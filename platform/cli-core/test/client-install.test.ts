import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const installer = "ops/client/install.sh";
let home: string, bin: string, rules: string, ob: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "client ' $test ")));
  bin = join(home, "my bin");
  rules = join(home, "rules $(false)");
  ob = join(bin, "ob");
  mkdirSync(join(rules, "demo"), { recursive: true });
  writeFileSync(join(rules, "demo/AGENTS.md"), "independent");
  writeFileSync(join(home, ".omnislash_repos_dir"), "/missing/stale");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(cmd: string[], env = {}) {
  const result = Bun.spawnSync(cmd, {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, OB_REMOTE: "0", ...env },
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function install(checkout = root, dir = rules) {
  return run(["/bin/bash", join(checkout, installer), bin, dir]);
}

test("real client reads independent rules from another cwd and respects caller overrides", () => {
  expect(install().code).toBe(0);
  const help = run([ob, "--help"]);
  expect(help.code).toBe(0);
  expect(help.out).toContain("project");
  const jasper = join(bin, "jasper");
  expect(readlinkSync(jasper)).toBe("ob");
  expect(run([jasper, "--help"])).toEqual(help);
  expect(help.out).toContain("jasper <command>");
  const cmd = [ob, "project", "rules", "demo", "--json"];
  expect(JSON.parse(run(cmd).out).rules).toBe("independent");
  mkdirSync(join(home, "demo"));
  writeFileSync(join(home, "demo/AGENTS.md"), "override");
  expect(JSON.parse(run(cmd, { OB_REPOS_DIR: home }).out).rules).toBe("override");
  expect(readFileSync(join(home, ".omnislash_repos_dir"), "utf8")).toBe("/missing/stale");
});

function fixture() {
  const next = join(home, "new checkout");
  mkdirSync(join(next, "ops/client"), { recursive: true });
  mkdirSync(join(next, "apps/cli/src"), { recursive: true });
  copyFileSync(join(root, installer), join(next, installer));
  copyFileSync(join(root, ".bun-version"), join(next, ".bun-version"));
  return next;
}

test("atomic update preserves cwd, config, arguments and status, then rolls back", () => {
  expect(install().code).toBe(0);
  const original = readFileSync(ob, "utf8");
  const next = fixture();
  writeFileSync(join(next, "apps/cli/src/index.ts"), `
    console.log(JSON.stringify([process.cwd(), process.env.OMNISLASH_API, ...process.argv.slice(2)]));
    process.exit(37);
  `);
  expect(install(next).code).toBe(0);
  const args = ["", "a b", "'\"$*", "--flag", "a\nb"];
  const result = run([ob, ...args], { OMNISLASH_API: "custom" });
  expect(result.code).toBe(37);
  expect(run([join(bin, "jasper"), ...args], { OMNISLASH_API: "custom" })).toEqual(result);
  expect(JSON.parse(result.out)).toEqual([home, "custom", ...args]);
  for (let i = 0; i < 2; i++) {
    expect(install().code).toBe(0);
    expect(readFileSync(ob, "utf8")).toBe(original);
  }
});

test("invalid checkout, rules or Bun floor leave no bin directory", () => {
  const next = fixture();
  expect(install(next).code).not.toBe(0);
  expect(install(root, join(home, "missing")).code).not.toBe(0);
  writeFileSync(join(next, "apps/cli/src/index.ts"), "");
  writeFileSync(join(next, ".bun-version"), "999.0.0");
  expect(install(next).code).not.toBe(0);
  expect(existsSync(bin)).toBe(false);
});

test("refuses an unrelated launcher and symlinks, including dangling ones", () => {
  mkdirSync(bin);
  writeFileSync(ob, "#!/bin/bash\necho mine");
  expect(install().code).not.toBe(0);
  expect(readFileSync(ob, "utf8")).toBe("#!/bin/bash\necho mine");
  for (const dest of [rules, join(home, "missing")]) {
    rmSync(ob);
    symlinkSync(dest, ob);
    expect(install().code).not.toBe(0);
    expect(readlinkSync(ob)).toBe(dest);
  }
});

test("a conflicting jasper executable or link blocks the update before replacing ob", () => {
  expect(install().code).toBe(0);
  const alias = join(bin, "jasper");
  const original = readFileSync(ob, "utf8");
  const other = join(home, "other");
  mkdirSync(other);
  rmSync(alias);
  writeFileSync(alias, "mine");
  expect(install(root, other).code).not.toBe(0);
  expect(readFileSync(alias, "utf8")).toBe("mine");
  expect(readFileSync(ob, "utf8")).toBe(original);
  for (const dest of [other, join(home, "missing"), "ob\n"]) {
    rmSync(alias);
    symlinkSync(dest, alias);
    expect(install(root, other).code).not.toBe(0);
    expect(readlinkSync(alias)).toBe(dest);
    expect(readFileSync(ob, "utf8")).toBe(original);
  }
});
