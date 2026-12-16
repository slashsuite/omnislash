import type { Alert } from "../server/alerts.ts";
import type { ScheduledJobWithRuns } from "../server/schedules.ts";

/** Group id for projects/jobs with no team (matches apps/cli/src/team.ts OTHER_GROUP). */
const OTHER_TEAM = "_other";

/** Filter alerts by active team: All teams shows all; a team shows alerts belonging to it. */
export function filterAlertsByTeam(alerts: readonly Alert[], team?: string): Alert[] {
  return team ? alerts.filter((a) => a.team === team) : [...alerts];
}

/** Filter scheduled jobs by active team: All teams shows all; OTHER_TEAM matches teamless (command) jobs. */
export function filterSchedulesByTeam(jobs: readonly ScheduledJobWithRuns[], team?: string): ScheduledJobWithRuns[] {
  if (!team) return [...jobs];
  if (team === OTHER_TEAM) return jobs.filter((j) => j.team === null);
  return jobs.filter((j) => j.team === team);
}
