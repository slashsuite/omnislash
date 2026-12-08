// Where a project's checkout is looked for when `repo_checkouts` does not say. Every lookup runs on a temporary home.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localCheckout } from "../../../apps/cli/src/commands/wiki.ts";
import { checkoutCandidates, teamFolders } from "../../../apps/cli/src/dev-folders.ts";
import { resolveRepoWith } from "../../cli-coord/src/commands/spinoff.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ob-dev-folders-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const dev = (...path: string[]) => join(home, "dev", ...path);

function repo(...path: string[]): string {
  mkdirSync(join(dev(...path), ".git"), { recursive: true });
  return dev(...path);
}

/** `~/dev/<folder>/home`, marked as `team`'s. */
function teamHome(folder: string, team = folder): void {
  writeFileSync(join(repo(folder, "home"), ".git", "config"), `[ob]\n\tteam = ${team}\n`);
}

describe("the candidates", () => {
  test("with no team folder, or no ~/dev at all, ~/dev/<name> is the only one", () => {
    expect(checkoutCandidates("oar", home)).toEqual([dev("oar")]);
    repo("oar");
    repo("scratch", "oar");
    repo("scratch", "home");
    expect(teamFolders(home)).toEqual([]);
    expect(checkoutCandidates("oar", home)).toEqual([dev("oar")]);
  });

  test("each team folder by name, then ~/dev/<name>; a home marked as another team's makes none", () => {
    teamHome("crew");
    teamHome("boat");
    teamHome("copy", "crew");
    expect(teamFolders(home)).toEqual(["boat", "crew"]);
    expect(checkoutCandidates("oar", home)).toEqual([dev("boat", "oar"), dev("crew", "oar"), dev("oar")]);
    for (const name of ["home", "Home"]) expect(checkoutCandidates(name, home)).toEqual([dev(name)]);
  });
});

const lookups: Array<[string, (checkouts: Record<string, string>, name: string) => string | null]> = [
  ["localCheckout", (checkouts, name) => localCheckout(checkouts, name, home)],
  [
    "resolveRepoWith",
    (checkouts, name) => {
      try {
        return resolveRepoWith(checkouts, `owner/${name}`, home);
      } catch {
        return null;
      }
    },
  ],
];

for (const [name, find] of lookups) {
  test(`${name}: the mapped repo, then the team folder, then ~/dev/<name>`, () => {
    teamHome("crew");
    const flat = repo("oar");
    expect(find({}, "oar")).toBe(flat);
    const inTeam = repo("crew", "oar");
    expect(find({}, "oar")).toBe(inTeam);
    const mapped = repo("elsewhere", "oar");
    expect(find({ oar: mapped }, "oar")).toBe(mapped);
    expect(find({ oar: dev("gone") }, "oar")).toBe(inTeam);
    rmSync(flat, { recursive: true });
    expect(find({}, "oar")).toBe(inTeam);
  });

  test(`${name}: an unmarked folder is not searched, and \`home\` is never a team's home`, () => {
    teamHome("crew");
    repo("scratch", "oar");
    expect(find({}, "oar")).toBeNull();
    expect(find({}, "home")).toBeNull();
  });
}

test("resolveRepoWith's error names every place it tried", () => {
  teamHome("crew");
  expect(() => resolveRepoWith({}, "owner/oar", home)).toThrow(`none of ${dev("crew", "oar")}, ${dev("oar")} is a git repo`);
});
