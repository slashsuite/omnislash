// A team's spinoff rows, read from the store: shared by `ob role tick`'s findings and the scheduled jobs that fire only
// while a build is in flight.
import type { Store } from "./db/store.ts";
import { listProjects } from "./project.ts";
import { settingFor } from "./settings.ts";
import { listTeams, teamMembersIn } from "./team.ts";
import { listSpinoffs, parseJsonMap, rowsInTeam } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { IN_FLIGHT } from "../../../platform/cli-coord/src/spinoff-vocab.ts";

/** Every live row (queued ones included) by id, and the team's member projects and own live rows. */
export async function teamRows(s: Store, team: string) {
  const members = teamMembersIn(team, (await listTeams(s)).map((t) => t.name), await listProjects(s));
  const checkouts = parseJsonMap(await settingFor(s, "repo_checkouts"));
  const live = (await listSpinoffs(s)).filter((r) => IN_FLIGHT.has(r.status)).sort((a, b) => a.id - b.id);
  return { members, checkouts, live, teamLive: rowsInTeam(live, members, checkouts) };
}

/** Whether a row waits only on the owner: handed off in the owner's merge call, or building with a needs-human verdict. */
export function waitsOnOwner(row: { status: string; phase?: string | null; verdict?: string | null }): boolean {
  if (row.status === "ready-for-gate") return row.phase === "owner_merge_call";
  if (row.status === "launching" || row.status === "launched") return row.verdict === "needs-human";
  return false;
}

/** Whether the team has a row launching, building or handed off that does not wait only on the owner. A queued row
 * (stored `pending`) has no builder yet. */
export async function teamHasBuildInFlight(s: Store, team: string): Promise<boolean> {
  return (await teamRows(s, team)).teamLive.some((r) => r.status !== "pending" && !waitsOnOwner(r));
}
