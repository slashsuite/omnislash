// A team's home: the local git repo its role threads (architect, sentinel, muse) open in, at `~/dev/<team>/home`, beside
// the member checkouts. Nothing about it is stored on the server, because teams are shared between machines and a path
// is not. The repo is the team's home when its own git config has `ob.team=<team>`; a worktree of it shares that config.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { checkoutCandidates, homeTeamOf, TEAM_HOME_DIR, teamFolders } from "./dev-folders.ts";
import { AppError } from "./errors.ts";
import { checkoutRootOf, worktreeRepoOf } from "./t3/dispatch.ts";
import type { TeamView } from "./team.ts";

const BLOCK_START = "<!-- ob team home: start (written by `ob t3 team home`; edit outside this block) -->";
const BLOCK_END = "<!-- ob team home: end -->";
const HOME_FILES = ["AGENTS.md", "CLAUDE.md"];

/** `$HOME` read at call time (`os.homedir()` is fixed when the process starts). */
function userHome(): string {
  return process.env.HOME || homedir();
}

/** Where a team's home is on this machine, made or not. `OB_TEAM_HOMES_DIR` replaces `~/dev` (the test suite sets it). */
function teamHomePath(team: string): string {
  return join(process.env.OB_TEAM_HOMES_DIR || join(userHome(), "dev"), team, TEAM_HOME_DIR);
}

/** The team whose home `path` is in (the home, a directory inside it or a worktree of it), or null. */
export function homeTeamAt(path: string): string | null {
  const root = checkoutRootOf(path);
  return root ? homeTeamOf(worktreeRepoOf(root) ?? root) : null;
}

/** The team's home on this machine, or null when it has none. */
export function teamHomeOf(team: string): string | null {
  const path = teamHomePath(team);
  return homeTeamOf(path) === team ? path : null;
}

/**
 * A member project's checkout: its `repo_checkouts` entry, else the first of `checkoutCandidates`, a worktree read as
 * its repo. Unlike `resolveRepoWith` it never tries the id as a path, so the answer is the same from every cwd.
 */
function memberCheckout(id: string, checkouts: Record<string, string>, teams: string[]): string | null {
  const found = [checkouts[id], ...checkoutCandidates(id, userHome(), teams)].find((p) => p && existsSync(join(p, ".git")));
  return found ? (worktreeRepoOf(found) ?? found) : null;
}

/** The first member checkout on this machine that is not itself a team's home, or null. */
export function memberCheckoutOf(team: TeamView, checkouts: Record<string, string>): string | null {
  const teams = teamFolders(userHome());
  return team.members.map((id) => memberCheckout(id, checkouts, teams)).find((path) => path && !homeTeamOf(path)) ?? null;
}

/** The generated part of a home's AGENTS.md, markers included. */
function homeBlock(team: TeamView, checkouts: Record<string, string>): string {
  const teams = teamFolders(userHome());
  const members = team.members.map((id) => {
    const path = memberCheckout(id, checkouts, teams);
    return `- ${id}: ${path ? `\`${path}\`` : "not on this machine"}`;
  });
  return [
    BLOCK_START,
    `# Team ${team.name}`,
    "",
    "Member projects and their checkouts on this machine:",
    "",
    ...(members.length > 0 ? members : ["- none yet"]),
    "",
    "Rules:",
    "",
    "- This repo is where the team's role threads run. It holds no product code.",
    "- Read and dispatch against a member's checkout, with that repo's `AGENTS.md` and `ob project rules <project>`.",
    `- \`ob t3 team show ${team.name}\` is the current member list.`,
    `- \`ob role status ${team.name}\` says which thread is each role's open run.`,
    BLOCK_END,
  ].join("\n");
}

/**
 * `text` with its block replaced, or the block put first when it has none. Text outside the block is kept: the block
 * starts at the last start marker before its end, so a stray start marker above it is text. Pure.
 */
function withBlock(text: string, block: string): string {
  const first = text.indexOf(BLOCK_START);
  const end = first < 0 ? -1 : text.indexOf(BLOCK_END, first);
  if (end >= 0) return text.slice(0, text.lastIndexOf(BLOCK_START, end)) + block + text.slice(end + BLOCK_END.length);
  return text ? `${block}\n\n${text}` : `${block}\n`;
}

/** Run git in the home. A git hook's exported repo variables are dropped, or git would act on the hook's repo. */
function git(path: string, args: string[], okCodes: number[] = [0]): number {
  const { GIT_DIR: _d, GIT_WORK_TREE: _w, GIT_INDEX_FILE: _i, GIT_COMMON_DIR: _c, ...env } = process.env;
  const r = spawnSync("git", ["-C", path, ...args], { encoding: "utf8", env });
  if (r.error || r.status === null || !okCodes.includes(r.status)) {
    throw new AppError(`git ${args[0]} failed in ${path}: ${r.error?.message ?? (r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`)}`);
  }
  return r.status;
}

/**
 * Make or update the team's home and commit what changed; false when nothing did. A path that is neither empty nor
 * this team's home, or a team folder that is itself a repo, is refused before anything is written. A run that stopped
 * before its commit is finished.
 */
export function writeTeamHome(team: TeamView, checkouts: Record<string, string>): { path: string; changed: boolean } {
  const path = teamHomePath(team.name);
  const folder = dirname(path);
  if (existsSync(join(folder, ".git"))) {
    throw new AppError(`${folder} is a git repo, so team ${team.name}'s home cannot go in it and nothing was changed; move that repo away and re-run`);
  }
  if (!teamHomeOf(team.name)) {
    if (existsSync(path) && !isEmptyDir(path)) {
      throw new AppError(`${path} exists and is not team ${team.name}'s home, so nothing in it was changed; move it away and re-run`);
    }
    mkdirSync(path, { recursive: true });
    git(path, ["init", "-q", "-b", "main"]);
    git(path, ["config", "--local", "ob.team", team.name]);
  }
  const agents = join(path, "AGENTS.md");
  const before = existsSync(agents) ? readFileSync(agents, "utf8") : "";
  const after = withBlock(before, homeBlock(team, checkouts));
  if (after !== before) writeFileSync(agents, after);
  const claude = join(path, "CLAUDE.md");
  if (!existsSync(claude)) writeFileSync(claude, "@AGENTS.md\n");
  // Forced: a global gitignore may list either name.
  git(path, ["add", "-f", "--", ...HOME_FILES]);
  const changed = git(path, ["diff", "--cached", "--quiet", "--", ...HOME_FILES], [0, 1]) === 1;
  if (changed) git(path, ["commit", "-q", "-m", "chore: update the team home", "--", ...HOME_FILES]);
  return { path, changed };
}

function isEmptyDir(path: string): boolean {
  try {
    return readdirSync(path).length === 0;
  } catch {
    return false; // a file, or a directory this user cannot read
  }
}
