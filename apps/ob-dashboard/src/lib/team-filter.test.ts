import { describe, expect, test } from "bun:test";
import { filterAlertsByTeam, filterSchedulesByTeam } from "./team-filter.ts";
import type { Alert } from "../server/alerts.ts";
import type { ScheduledJobWithRuns } from "../server/schedules.ts";

const alert = (key: string, team: string | null): Alert => ({
  key,
  rule: 4,
  label: "blocked",
  entity: key,
  message: key,
  state_hash: "h",
  team,
});

const job = (id: number, name: string, team: string | null): ScheduledJobWithRuns => ({
  id,
  name,
  enabled: true,
  schedule_kind: "interval",
  schedule_expr: "1h",
  target_kind: team ? "role" : "command",
  team,
  role: team ? "architect" : null,
  prompt: team ? "check" : null,
  command: team ? null : "echo ok",
  cwd: null,
  host: null,
  respect_good_night: true,
  only_while_building: false,
  next_run_at: null,
  last_run_at: null,
  last_status: null,
  last_error: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  runs: [],
  consecutive_failures: 0,
  latest_failed_run_id: null,
});

describe("filterAlertsByTeam", () => {
  const list = [alert("a-slash", "slash"), alert("a-other", "_other"), alert("a-global", null)];

  test("All teams returns every alert including global ones", () => {
    expect(filterAlertsByTeam(list).map((a) => a.key)).toEqual(["a-slash", "a-other", "a-global"]);
    expect(filterAlertsByTeam(list, "").map((a) => a.key)).toEqual(["a-slash", "a-other", "a-global"]);
  });

  test("single team and Other match only their alerts", () => {
    expect(filterAlertsByTeam(list, "slash").map((a) => a.key)).toEqual(["a-slash"]);
    expect(filterAlertsByTeam(list, "_other").map((a) => a.key)).toEqual(["a-other"]);
    expect(filterAlertsByTeam(list, "personal")).toEqual([]);
  });
});

describe("filterSchedulesByTeam", () => {
  const list = [job(1, "slash-job", "slash"), job(2, "personal-job", "personal"), job(3, "cmd-job", null)];

  test("All teams returns every scheduled job", () => {
    expect(filterSchedulesByTeam(list).map((j) => j.name)).toEqual(["slash-job", "personal-job", "cmd-job"]);
  });

  test("a named team returns only that team's jobs, and Other matches teamless command jobs", () => {
    expect(filterSchedulesByTeam(list, "slash").map((j) => j.name)).toEqual(["slash-job"]);
    expect(filterSchedulesByTeam(list, "personal").map((j) => j.name)).toEqual(["personal-job"]);
    expect(filterSchedulesByTeam(list, "_other").map((j) => j.name)).toEqual(["cmd-job"]);
  });
});
