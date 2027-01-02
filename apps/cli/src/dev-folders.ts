


import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The directory in a team folder that is the team's home repo, so never a project's checkout. */
export const TEAM_HOME_DIR = "home";

/**
 * The team a repo checkout is the home of, or null. Reads the repo's own config file, so a plain directory inside
 * another repo never answers with that repo's marker.
 */
export function homeTeamOf(repo: string): string | null {
  const config = join(repo, ".git", "config");
  if (!existsSync(config)) return null;
  const r = spawnSync("git", ["config", "--file", config, "--get", "ob.team"], { encoding: "utf8" });
  return (r.status === 0 && r.stdout.trim()) || null;
}

/** The names of the team folders, sorted: each `~/dev/<x>` whose `home` is team x's. None when `~/dev` cannot be read. */
export function teamFolders(home: string): string[] {
  const dev = join(home, "dev");
  let names: string[];
  try {
    names = readdirSync(dev);
  } catch {
    return [];
  }
  return names.sort().filter((name) => homeTeamOf(join(dev, name, TEAM_HOME_DIR)) === name);
}

/** Every place a project's checkout can be, best first; `~/dev/<name>` is always the last. Pass `teams` to look up many names. */
export function checkoutCandidates(name: string, home: string, teams: string[] = teamFolders(home)): string[] {
  const dev = join(home, "dev");

  const inTeams = name.toLowerCase() === TEAM_HOME_DIR ? [] : teams.map((team) => join(dev, team, name));
  return [...inTeams, join(dev, name)];
}
