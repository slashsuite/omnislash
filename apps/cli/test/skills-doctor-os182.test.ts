// OS-182: `ob skills doctor [--fix]` against a temp HOME with two fake checkouts, ~/dev/personal and
// ~/dev/omnislash, each a real git repo whose commit dates decide which copy of a skill is newer.
import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migratedDbPath, runCli, spawnBudget } from "./helpers.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function git(repo: string, args: string[], date?: string): void {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  if (date) Object.assign(env, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  const r = Bun.spawnSync(["git", "-C", repo, ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

/** Write `skills/<name>/SKILL.md` in `repo` and commit it on `date`. */
function skill(repo: string, name: string, body: string, date: string): void {
  mkdirSync(join(repo, "skills", name), { recursive: true });
  writeFileSync(join(repo, "skills", name, "SKILL.md"), body);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", name], date);
}

/**
 * HOME with ~/.claude/skills linking every skill at the personal checkout:
 *   same      identical in both
 *   newer     differs, omnislash committed later  -> --fix repoints it
 *   older     differs, personal committed later    -> listed only
 *   exclusive only in personal                  -> left alone
 * plus a link outside both checkouts and a plain directory, which are not listed.
 */
function fakeHome(folder = "dev"): { home: string; personal: string; slash: string; links: string } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ob-os182-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const personal = join(home, folder, "personal");
  const slash = join(home, folder, "omnislash");
  for (const repo of [personal, slash]) {
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q"]);
  }
  skill(personal, "same", "one\n", "2026-11-01T00:00:00Z");
  skill(slash, "same", "one\n", "2026-11-01T00:00:00Z");
  skill(personal, "newer", "old\n", "2026-11-02T00:00:00Z");
  skill(slash, "newer", "new\n", "2026-11-10T00:00:00Z");
  skill(slash, "older", "stale\n", "2026-11-03T00:00:00Z");
  skill(personal, "older", "fresh\n", "2026-11-12T00:00:00Z");
  skill(personal, "exclusive", "x\n", "2026-11-04T00:00:00Z");
  const links = join(home, ".claude", "skills");
  mkdirSync(links, { recursive: true });
  for (const name of ["same", "newer", "older", "exclusive"]) symlinkSync(join(personal, "skills", name), join(links, name));
  const elsewhere = join(home, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(links, "foreign"));
  mkdirSync(join(links, "plain"));
  return { home, personal, slash, links };
}

async function doctor(home: string, args: string[] = []) {
  const prev = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(home, "custom-codex");
  process.env.HOME = home;
  try {
    return await runCli(migratedDbPath(), ["skills", "doctor", ...args]);
  } finally {
    process.env.HOME = prev;
    if (prevCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodex;
  }
}

test("doctor lists every link into a checkout with its state and changes nothing", async () => {
  const { home, personal, links } = fakeHome();
  const res = await doctor(home);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
  expect(res.out.trim().split("\n")).toEqual([
    `exclusive ${join(personal, "skills", "exclusive")} personal-only`,
    `newer ${join(personal, "skills", "newer")} differs (omnislash newer)`,
    `older ${join(personal, "skills", "older")} differs (personal newer)`,
    `same ${join(personal, "skills", "same")} same`,
    `codex ${join(home, "custom-codex", "skills")} no-codex (start Codex first)`,
    `antigravity ${join(home, ".gemini", "config", "skills")} no-agy (start Antigravity first)`,
    `antigravity ${join(home, ".gemini", "config", "skills.json")} no-agy (no ~/.gemini; left as is)`,
  ]);
  for (const name of ["same", "newer", "older", "exclusive"]) expect(readlinkSync(join(links, name))).toBe(join(personal, "skills", name));
}, spawnBudget(20));

test("doctor finds both checkouts in a team folder", async () => {
  const { home, personal } = fakeHome("dev/crew");
  const teamHome = join(home, "dev", "crew", "home");
  mkdirSync(teamHome);
  git(teamHome, ["init", "-q"]);
  git(teamHome, ["config", "ob.team", "crew"]);
  const res = await doctor(home);
  expect(res.code).toBe(0);
  expect(res.out).toContain(`newer ${join(personal, "skills", "newer")} differs (omnislash newer)`);
}, spawnBudget(20));

test("--fix repoints only the link omnislash is newer on", async () => {
  const { home, personal, slash, links } = fakeHome();
  const res = await doctor(home, ["--fix"]);
  expect(res.code).toBe(0);
  expect(res.out).toContain(`newer ${join(personal, "skills", "newer")} differs (omnislash newer; repointed to ${join(slash, "skills", "newer")})`);
  expect(res.out).toContain(`older ${join(personal, "skills", "older")} differs (personal newer; left as is)`);
  expect(readlinkSync(join(links, "newer"))).toBe(join(slash, "skills", "newer"));
  expect(readlinkSync(join(links, "older"))).toBe(join(personal, "skills", "older"));
  expect(readlinkSync(join(links, "exclusive"))).toBe(join(personal, "skills", "exclusive"));
  expect(readlinkSync(join(links, "same"))).toBe(join(personal, "skills", "same"));
  expect(readlinkSync(join(links, "foreign"))).toBe(join(home, "elsewhere"));
  expect(lstatSync(join(links, "plain")).isDirectory()).toBe(true);
  expect(existsSync(join(personal, "skills", "newer", "SKILL.md"))).toBe(true);

  // A second run reads the repointed link as the omnislash copy.
  const again = await doctor(home);
  expect(again.out).toContain(`newer ${join(slash, "skills", "newer")} same`);
}, spawnBudget(20));

test("a bare --fix is expanded only when skills is the command", async () => {
  const { expandSkillsFixFlag } = await import("../src/commands/skills.ts");
  const { FLAGS } = await import("../src/cli.ts");
  const x = (argv: string[]) => expandSkillsFixFlag(argv, FLAGS);
  expect(x(["--db", "/x.db", "skills", "doctor", "--fix"])).toEqual(["--db", "/x.db", "skills", "doctor", "--fix="]);
  expect(x(["skills", "--json", "doctor", "--fix"])).toEqual(["skills", "--json", "doctor", "--fix="]);
  expect(x(["wiki", "log", "skills", "doctor", "--fix", "x"])).toEqual(["wiki", "log", "skills", "doctor", "--fix", "x"]);
  expect(x(["lease", "run", "k", "--", "ob", "skills", "doctor", "--fix"])).toEqual(["lease", "run", "k", "--", "ob", "skills", "doctor", "--fix"]);
});

test("--fix with a value is refused and changes nothing", async () => {
  const { home, personal, links } = fakeHome();
  const res = await doctor(home, ["--fix=false"]);
  expect(res.code).toBe(2);
  expect((await doctor(home, ["--fix", "false"])).code).toBe(2);
  expect(readlinkSync(join(links, "newer"))).toBe(join(personal, "skills", "newer"));
}, spawnBudget(20));

test("a dangling link into personal whose skill omnislash still has is differs, and --fix repoints it", async () => {
  const { home, personal, links } = fakeHome();
  symlinkSync(join(personal, "skills", "gone"), join(links, "gone"));
  mkdirSync(join(home, "dev", "omnislash", "skills", "gone"), { recursive: true });
  writeFileSync(join(home, "dev", "omnislash", "skills", "gone", "SKILL.md"), "here\n");
  git(join(home, "dev", "omnislash"), ["add", "-A"]);
  git(join(home, "dev", "omnislash"), ["commit", "-q", "-m", "gone"], "2026-11-20T00:00:00Z");
  const res = await doctor(home);
  expect(res.out).toContain(`gone ${join(personal, "skills", "gone")} differs (omnislash newer)`);
  await doctor(home, ["--fix"]);
  expect(readlinkSync(join(links, "gone"))).toBe(join(home, "dev", "omnislash", "skills", "gone"));
}, spawnBudget(20));

/** A home with ~/dev/omnislash and a private checkout under each of `names`, each with a skill linked from ~/.claude/skills. */
function privateHome(names: string[]): { home: string; repos: Record<string, string> } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ob-os182-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const repos: Record<string, string> = {};
  for (const n of ["omnislash", ...names]) {
    repos[n] = join(home, "dev", n);
    mkdirSync(repos[n]!, { recursive: true });
    git(repos[n]!, ["init", "-q"]);
    skill(repos[n]!, `mine-${n}`, `${n}\n`, "2026-11-01T00:00:00Z");
  }
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  for (const n of names) symlinkSync(join(repos[n]!, "skills", `mine-${n}`), join(home, ".claude", "skills", `mine-${n}`));
  return { home, repos };
}

for (const names of [[], ["omnibus"], ["personal", "omnibus"]]) {
  test(`doctor and --fix ignore legacy links with checkouts [${names.join(", ")}]`, async () => {
    const { home, repos } = privateHome(names);
    const target = join(home, "dev", "omnibus", "skills", "mine-omnibus");
    const link = join(home, ".claude", "skills", "mine-omnibus");
    if (!names.includes("omnibus")) symlinkSync(target, link);
    skill(repos.omnislash!, "mine-omnibus", "new", "2026-11-20T00:00:00Z");
    for (const args of [["--json"], ["--fix", "--json"]]) {
      const res = await doctor(home, args);
      expect(res.code).toBe(0);
      const report = JSON.parse(res.out);
      expect(report.links).toEqual(names.includes("personal") ? [expect.objectContaining({ name: "mine-personal", state: "personal-only" })] : []);
      expect(report.claude.conflicts).toContain("mine-omnibus");
      expect(readlinkSync(link)).toBe(target);
    }
  }, spawnBudget(20));
}

// Antigravity reads no ~/.claude/skills; ~/.gemini/config/skills.json names omnislash's skills folder instead.
const agyLine = (home: string) => `antigravity ${join(home, ".gemini", "config", "skills.json")}`;

test("antigravity: a missing skills.json is reported, and --fix writes one entry at omnislash's skills folder", async () => {
  const { home, slash } = fakeHome();
  mkdirSync(join(home, ".gemini"));
  const res = await doctor(home);
  expect(res.code).toBe(0);
  expect(res.out).toContain(`${agyLine(home)} missing (--fix adds an entry for ${join(slash, "skills")})`);
  expect(existsSync(join(home, ".gemini", "config", "skills.json"))).toBe(false);

  const fixed = await doctor(home, ["--fix"]);
  expect(fixed.out).toContain(`${agyLine(home)} linked (wrote an entry for ${join(slash, "skills")})`);
  expect(JSON.parse(readFileSync(join(home, ".gemini", "config", "skills.json"), "utf8"))).toEqual({ entries: [{ path: join(slash, "skills") }] });

  const again = await doctor(home);
  expect(again.out).toContain(`${agyLine(home)} linked (${join(slash, "skills")})`);
}, spawnBudget(20));

test("antigravity: --fix adds the entry beside the ones already there, and a ~/ entry counts as linked", async () => {
  const { home, slash } = fakeHome();
  const config = join(home, ".gemini", "config", "skills.json");
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(config, JSON.stringify({ inherits: [{ path: "/x/skills.json" }], entries: [{ path: "~/mine" }] }));
  expect((await doctor(home)).out).toContain(`${agyLine(home)} unlinked`);
  await doctor(home, ["--fix"]);
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
    inherits: [{ path: "/x/skills.json" }],
    entries: [{ path: "~/mine" }, { path: join(slash, "skills") }],
  });

  writeFileSync(config, JSON.stringify({ entries: [{ path: "~/dev/omnislash/skills" }] }));
  expect((await doctor(home)).out).toContain(`${agyLine(home)} linked`);
}, spawnBudget(20));

test("antigravity: an unreadable skills.json is reported and --fix leaves it as is", async () => {
  const { home } = fakeHome();
  const config = join(home, ".gemini", "config", "skills.json");
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(config, "{ not json");
  const res = await doctor(home, ["--fix"]);
  expect(res.code).toBe(0);
  expect(res.out).toContain(`${agyLine(home)} unreadable (`);
  expect(readFileSync(config, "utf8")).toBe("{ not json");
}, spawnBudget(20));

test("antigravity: with no omnislash skills folder --fix writes no entry", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ob-os182-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".gemini"));
  const res = await doctor(home, ["--fix"]);
  expect(res.code).toBe(0);
  expect(res.out).toContain(`${agyLine(home)} no-checkout (no ${join(home, "dev", "omnislash", "skills")}; left as is)`);
  expect(existsSync(join(home, ".gemini", "config", "skills.json"))).toBe(false);
}, spawnBudget(20));

test("antigravity: --json carries the entry beside the links", async () => {
  const { home, slash } = fakeHome();
  mkdirSync(join(home, ".gemini"));
  const res = await doctor(home, ["--json"]);
  const parsed = JSON.parse(res.out) as { links: unknown[]; antigravity: { state: string; skills: string } };
  expect(parsed.links).toHaveLength(4);
  expect(parsed.antigravity).toMatchObject({ state: "missing", skills: join(slash, "skills") });
}, spawnBudget(20));

function emptyCheckout() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ob-skills-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const slash = join(home, "dev", "omnislash");
  mkdirSync(join(slash, "skills"), { recursive: true });
  git(slash, ["init", "-q"]);
  return { home, slash };
}

test("doctor migrates flat provider links, prunes removed skills and leaves unrelated links alone", async () => {
  const { home, slash } = emptyCheckout();
  const source = join(slash, "skills");
  const codex = join(home, "custom-codex", "skills");
  const agy = join(home, ".gemini", "config", "skills");
  const names = ["ob-morning-planning", "ob-other"];
  for (const name of names) skill(slash, name, "hello", "2026-11-01T00:00:00Z");
  for (const dir of [codex, agy]) {
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(source, "ob-old"), join(dir, "ob-old"));
    for (const name of ["omarchy", "superwhisper", "ob-foreign"]) symlinkSync(home, join(dir, name));
  }
  const nested = join(codex, "omnislash");
  symlinkSync(source, nested);
  expect((await doctor(home)).out).toContain(`codex ${codex} drift`);
  expect(readlinkSync(nested)).toBe(source);
  expect(existsSync(join(agy, names[0]!))).toBe(false);
  for (let i = 0; i < 2; i++) {
    const parsed = JSON.parse((await doctor(home, ["--fix", "--json"])).out);
    for (const provider of [parsed.codex, parsed.agyLinks]) expect(provider).toMatchObject({ state: "linked", names });
    expect(lstatSync(nested, { throwIfNoEntry: false })).toBeUndefined();
    for (const dir of [codex, agy]) {
      for (const name of names) expect(readlinkSync(join(dir, name))).toBe(join(source, name));
      expect(lstatSync(join(dir, "ob-old"), { throwIfNoEntry: false })).toBeUndefined();
      for (const name of ["omarchy", "superwhisper", "ob-foreign"]) expect(readlinkSync(join(dir, name))).toBe(home);
    }
  }
  const report = (await doctor(home)).out;
  for (const dir of [codex, agy]) expect(report).toContain(`${dir} linked`);
  const conflict = join(codex, "ob-other");
  rmSync(conflict);
  symlinkSync(source, nested);
  symlinkSync(join(home, "gone"), conflict);
  expect((await doctor(home, ["--fix"])).out).toContain(`codex ${codex} conflict`);
  expect(readlinkSync(conflict)).toBe(join(home, "gone"));
  expect(lstatSync(nested, { throwIfNoEntry: false })).toBeUndefined();
}, spawnBudget(20));

test("doctor prunes managed links even after the last ob skill is removed", async () => {
  const { home, slash } = emptyCheckout();
  const dir = join(home, "custom-codex", "skills");
  mkdirSync(dir, { recursive: true });
  symlinkSync(join(slash, "skills"), join(dir, "omnislash"));
  symlinkSync(join(slash, "skills", "ob-old"), join(dir, "ob-old"));
  expect((await doctor(home, ["--fix"])).out).toContain(`codex ${dir} no-skills`);
  for (const name of ["omnislash", "ob-old"]) expect(lstatSync(join(dir, name), { throwIfNoEntry: false })).toBeUndefined();
}, spawnBudget(20));

test("Codex requires explicit invocation for role skills before linking", async () => {
  const { home, slash } = fakeHome();
  const root = join(home, "custom-codex");
  mkdirSync(root);
  skill(slash, "ob-role", "---\ndisable-model-invocation: true\n---\n", "2026-11-01T00:00:00Z");
  expect((await doctor(home, ["--fix"])).out).toContain("missing-policy");
  expect(existsSync(join(root, "skills"))).toBe(false);
  const agents = join(slash, "skills", "ob-role", "agents");
  mkdirSync(agents);
  writeFileSync(join(agents, "openai.yaml"), "policy:\n  allow_implicit_invocation: false\n");
  expect((await doctor(home, ["--fix"])).out).toContain(`codex ${join(root, "skills")} linked`);
}, spawnBudget(20));

test("all providers install mixed names and retire only same-name checkout links", async () => {
  const { home, slash, links } = fakeHome();
  const source = join(slash, "skills");
  const dirs = [links, join(home, "custom-codex", "skills"), join(home, ".gemini", "config", "skills")];
  for (const name of ["plain-skill", "ob-example"]) skill(slash, name, "example", "2026-11-01T00:00:00Z");
  writeFileSync(join(source, "README.md"), "index");
  mkdirSync(join(source, "empty"));
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(source, "removed"), join(dir, "removed"));
    symlinkSync(join(source, "empty"), join(dir, "empty"));
    symlinkSync(join(source, "removed"), join(dir, "alias"));
    symlinkSync(join(home, "other", "skills", "external"), join(dir, "external"));
  }
  const report = JSON.parse((await doctor(home, ["--json"])).out);
  for (const provider of [report.claude, report.codex, report.agyLinks]) {
    expect(provider.pending).toEqual(expect.arrayContaining(["plain-skill", "ob-example", "removed", "empty"]));
    expect(provider.names).not.toContain("README.md");
    expect(provider.conflicts).toEqual([]);
    expect(lstatSync(join(provider.link, "removed")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(provider.link, "plain-skill"))).toBe(false);
  }
  expect(report.links).toContainEqual(expect.objectContaining({ name: "alias", state: "same" }));
  expect(report.links.map((link: { name: string }) => link.name)).not.toContain("removed");
  expect(report.claude.pending.sort()).toEqual(["empty", "ob-example", "plain-skill", "removed"]);
  expect((await doctor(home, ["--fix"])).code).toBe(0);
  for (const dir of dirs) {
    for (const name of ["plain-skill", "ob-example"]) expect(readlinkSync(join(dir, name))).toBe(join(source, name));
    for (const name of ["removed", "empty"]) expect(lstatSync(join(dir, name), { throwIfNoEntry: false })).toBeUndefined();
    expect(readlinkSync(join(dir, "alias"))).toBe(join(source, "removed"));
    expect(readlinkSync(join(dir, "external"))).toBe(join(home, "other", "skills", "external"));
  }
}, spawnBudget(20));

test("all providers report and preserve directories, foreign skills and mismatched targets", async () => {
  const { home, slash, links } = fakeHome();
  for (const name of ["plain", "foreign", "alias"]) skill(slash, name, "example", "2026-11-01T00:00:00Z");
  const other = join(home, "other", "skills", "foreign");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "SKILL.md"), "other");
  for (const dir of [links, join(home, "custom-codex", "skills"), join(home, ".gemini", "config", "skills")]) {
    mkdirSync(dir, { recursive: true });
    if (dir === links) rmSync(join(dir, "foreign"));
    else mkdirSync(join(dir, "plain"));
    symlinkSync(other, join(dir, "foreign"));
    symlinkSync(join(slash, "skills", "same"), join(dir, "alias"));
  }
  for (const args of [["--json"], ["--json", "--fix"]]) {
    const report = JSON.parse((await doctor(home, args)).out);
    for (const provider of [report.claude, report.codex, report.agyLinks]) {
      expect(provider.conflicts).toEqual(["alias", "foreign", "plain"]);
      expect(lstatSync(join(provider.link, "plain")).isDirectory()).toBe(true);
      expect(readlinkSync(join(provider.link, "foreign"))).toBe(other);
      expect(readlinkSync(join(provider.link, "alias"))).toBe(join(slash, "skills", "same"));
    }
  }
}, spawnBudget(20));

test("Codex refuses a plain forwarding stub without an explicit-only policy", async () => {
  const { home, slash } = fakeHome();
  mkdirSync(join(home, "custom-codex"));
  skill(slash, "old-name", "---\nname: old-name\ndisable-model-invocation: true\n---\nFollow new-name.", "2026-11-01T00:00:00Z");
  const report = JSON.parse((await doctor(home, ["--fix", "--json"])).out);
  expect(report.codex.state).toBe("missing-policy");
  expect(existsSync(report.codex.link)).toBe(false);
}, spawnBudget(20));

test("Claude skips a same-name link to the checkout README during inspection and repair", async () => {
  const { home, slash, links } = fakeHome();
  const readme = join(slash, "skills", "README.md");
  writeFileSync(readme, "index");
  symlinkSync(readme, join(links, "README.md"));
  const inspect = await doctor(home, ["--json"]);
  const repair = await doctor(home, ["--fix", "--json"]);
  expect([inspect.code, repair.code]).toEqual([0, 0]);
  for (const result of [inspect, repair]) {
    const report = JSON.parse(result.out);
    expect(report.claude.names).not.toContain("README.md");
    expect(report.links.map((link: { name: string }) => link.name)).not.toContain("README.md");
  }
  expect(readFileSync(readme, "utf8")).toBe("index");
}, spawnBudget(20));
