import { OTHER_GROUP } from "../../../cli/src/team.ts";
import type { Alert } from "../server/alerts.ts";
import type { ScheduledJobWithRuns } from "../server/schedules.ts";


/** Filter alerts by active team: All teams shows all; a team shows alerts belonging to it. */
export function filterAlertsByTeam(alerts: readonly Alert[], team?: string): Alert[] {
  return team ? alerts.filter((a) => a.team === team) : [...alerts];
}

/** Filter scheduled jobs by active team: All teams shows all; OTHER_GROUP matches teamless (command) jobs. */
export function filterSchedulesByTeam(jobs: readonly ScheduledJobWithRuns[], team?: string): ScheduledJobWithRuns[] {
  if (!team) return [...jobs];
  if (team === OTHER_GROUP) return jobs.filter((j) => j.team === null);
  return jobs.filter((j) => j.team === team);
}
