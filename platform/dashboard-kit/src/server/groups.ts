// OS-185: the dashboard's project groups. Jacobus reads most of the dashboard by group, not by project, and drills
// into one project only when he wants to. A group is a team (`ob t3 team`): every project carries its team_name.
// Projects in no team sit under one "Other" group. A team with no projects has nothing to show and is left out.
// Read-only.

import type { Store } from "../../../../apps/cli/src/db/store.ts";
import { AppError } from "../../../../apps/cli/src/errors.ts";
import { getProject, listProjects } from "../../../../apps/cli/src/project.ts";
import { listTeams, OTHER_GROUP } from "../../../../apps/cli/src/team.ts";

export { OTHER_GROUP };
/** The synthetic group covering every team's projects. An empty `?team=` selects it. */
export const ALL_TEAMS = "";

export interface GroupProject {
  id: string;
  label: string;
}

export interface ProjectGroup {
  /** The team name, OTHER_GROUP, or ALL_TEAMS. What `?team=` carries. */
  id: string;
  /** `<icon> <display name or name>`, "Other", or "All teams". */
  label: string;
  projects: GroupProject[];
}

export interface GroupScope {
  groups: ProjectGroup[];
  group: ProjectGroup;
  /** The project drilled into, or null for the whole group. */
  project: GroupProject | null;
  /** The projects the page reads: the one drilled into, else every project in the group. */
  projectIds: string[];
}

/** Every group with at least one project, the teams by name and Other last. */
export async function projectGroups(store: Store): Promise<ProjectGroup[]> {
  const [teams, projects] = await Promise.all([listTeams(store), listProjects(store)]);
  const label = (p: { name: string; display_name: string | null }) => p.display_name ?? p.name;
  const groups: ProjectGroup[] = teams.map((t) => ({
    id: t.name,
    label: `${t.icon?.trim() ? `${t.icon.trim()} ` : ""}${t.display_name?.trim() || t.name}`,
    projects: [],
  }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const other: ProjectGroup = { id: OTHER_GROUP, label: "Other", projects: [] };
  for (const p of projects) (byId.get(p.team_name ?? "") ?? other).projects.push({ id: p.id, label: label(p) });
  for (const g of groups) g.projects.sort((a, b) => a.label.localeCompare(b.label));
  other.projects.sort((a, b) => a.label.localeCompare(b.label));
  return [...groups, other].filter((g) => g.projects.length > 0);
}

/**
 * What a page shows for `?team=` and `?project=`. Omitting `?team=` (or naming an unknown one) selects the synthetic
 * "All teams" group covering every project sorted by label. Naming `?project=` alone keeps "All teams" as the group
 * and narrows `projectIds` to `[p.id]`; naming a team or `OTHER_GROUP` scopes to that group's projects (and narrows to
 * `[p.id]` when `?project=` belongs to that group). An unknown project is refused so a typo never reads as empty.
 */
export async function resolveScope(store: Store, ask: { team?: string | undefined; project?: string | undefined }): Promise<GroupScope> {
  const groups = await projectGroups(store);
  const allProjects = groups.flatMap((g) => g.projects).sort((a, b) => a.label.localeCompare(b.label));
  const allGroup: ProjectGroup = { id: ALL_TEAMS, label: "All teams", projects: allProjects };
  const namedGroup = ask.team ? groups.find((g) => g.id === ask.team) : undefined;
  const group = namedGroup ?? allGroup;

  if (ask.project !== undefined) {
    // By id or name, as `ob next --project` takes either.
    const found = await getProject(store, ask.project);
    const p = found ? allProjects.find((x) => x.id === found.id) : undefined;
    if (!p) throw new AppError(`no project '${ask.project}'`);
    if (group.projects.some((x) => x.id === p.id)) {
      return { groups, group, project: p, projectIds: [p.id] };
    }
    return { groups, group, project: null, projectIds: group.projects.map((x) => x.id) };
  }

  return { groups, group, project: null, projectIds: group.projects.map((p) => p.id) };
}
