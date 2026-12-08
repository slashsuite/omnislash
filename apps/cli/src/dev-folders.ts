// Where a project's checkout can be on this machine when `repo_checkouts` does not say: in a team folder
// (`~/dev/<team>/<name>`), else at `~/dev/<name>`. A team folder is marked by the team's home in it, so finding one
// needs no server and is the same on every machine. Nothing here imports a command.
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
  // Any case: on a case-insensitive disk `Home` is the home repo too.
  const inTeams = name.toLowerCase() === TEAM_HOME_DIR ? [] : teams.map((team) => join(dev, team, name));
  return [...inTeams, join(dev, name)];
}
