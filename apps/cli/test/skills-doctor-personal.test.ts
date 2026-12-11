import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migratedDbPath, runCli, spawnBudget } from "./helpers.ts";

// The private checkout may be called personal (after its rename) or omnibus: ob skills doctor compares against
// whichever is a git checkout, personal first.

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function git(repo: string, args: string[]): void {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const r = Bun.spawnSync(["git", "-C", repo, ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

function checkout(home: string, name: string, skill: string): string {
  const repo = join(home, "dev", name);
  mkdirSync(join(repo, "skills", skill), { recursive: true });
  git(repo, ["init", "-q"]);
  writeFileSync(join(repo, "skills", skill, "SKILL.md"), `${name}\n`);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", skill]);
  return repo;
}

function fakeHome(names: string[]): { home: string; repos: Record<string, string> } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ob-skills-personal-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const repos: Record<string, string> = { omnislash: checkout(home, "omnislash", "shared") };
  for (const n of names) repos[n] = checkout(home, n, "mine");
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  for (const n of names) symlinkSync(join(repos[n]!, "skills", "mine"), join(home, ".claude", "skills", `mine-${n}`));
  return { home, repos };
}

async function doctor(home: string) {
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    return await runCli(migratedDbPath(), ["skills", "doctor"]);
  } finally {
    process.env.HOME = prev;
  }
}

test("a home with ~/dev/personal and no omnibus: the doctor compares against personal", async () => {
  const { home, repos } = fakeHome(["personal"]);
  const res = await doctor(home);
  expect(res.code).toBe(0);
  expect(res.out.trim()).toBe(`mine-personal ${join(repos.personal!, "skills", "mine")} omnibus-only`);
}, spawnBudget(20));

test("with both personal and omnibus present, personal wins", async () => {
  const { home, repos } = fakeHome(["personal", "omnibus"]);
  const res = await doctor(home);
  expect(res.code).toBe(0);
  expect(res.out.trim()).toBe(`mine-personal ${join(repos.personal!, "skills", "mine")} omnibus-only`);
}, spawnBudget(20));
