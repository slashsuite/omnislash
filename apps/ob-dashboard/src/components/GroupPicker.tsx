import type { ChangeEvent } from "react";
import { Select } from "@slashsuite/ui-react";
import type { GroupProject, ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";

// The Queue and Timeline pages inherit the active team from the header's Team selector and drill into one
// project of that scope (or any project when All teams is active) via this Project selector.

const ALL_PROJECTS = "";

export type TeamSearch = { team?: string | undefined };
export type GroupSearch = TeamSearch & { project?: string | undefined };

export function GroupPicker({
  group,
  project,
  onChange,
}: {
  group: ProjectGroup;
  project: GroupProject | null;
  onChange: (next: GroupSearch) => void;
}) {
  return (
    <Select
      aria-label="Project"
      size="sm"
      value={project?.id ?? ALL_PROJECTS}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange({ team: group.id || undefined, project: e.target.value || undefined })}
      items={[{ value: ALL_PROJECTS, label: "All projects" }, ...group.projects.map((p) => ({ value: p.id, label: p.label }))]}
    />
  );
}

/** The team search param, kept only when it is a non-empty string. */
export function teamSearch(s: Record<string, unknown>): TeamSearch {
  return typeof s.team === "string" && s.team ? { team: s.team } : {};
}

/** The two search params, kept only when they are non-empty strings. */
export function groupSearch(s: Record<string, unknown>): GroupSearch {
  return {
    ...teamSearch(s),
    ...(typeof s.project === "string" && s.project ? { project: s.project } : {}),
  };
}
