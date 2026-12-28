import { describe, expect, test } from "bun:test";
import { eq } from "../../../apps/cli/src/db/orm.ts";
import { freshDb, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { computeAlerts } from "../../../apps/cli/src/commands/alerts.ts";
import { buildStatus } from "../../../apps/cli/src/commands/status.ts";
import { createItem, setBlocked } from "../../../apps/cli/src/items.ts";
import { setTodayRank } from "../../../apps/cli/src/workflow.ts";
import { addTeam, OTHER_GROUP } from "../../../apps/cli/src/team.ts";
import { createScheduledJob } from "../../../apps/cli/src/scheduled-jobs.ts";
import { snapshotFrom } from "../../../apps/cli/src/realtime.ts";
import { registerAgent } from "../../cli-coord/src/agent.ts";

const noFrontier = async () => [];

async function seedProjects() {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  await addTeam(store, { name: "slash", icon: "⚔️", display_name: "Slash" });
  await addTeam(store, { name: "personal", icon: "🏠", display_name: "Personal" });
  await registerTestProject(store, {
    name: "omnislash",
    kind: "side",
    team: "slash",
    remote: "git@github.com:slashsuite/omnislash.git",
  });
  await registerTestProject(store, {
    name: "budget",
    kind: "side",
    team: "personal",
    remote: "https://github.com/acme/budget.git",
  });
  await registerTestProject(store, {
    name: "orphan",
    kind: "side",
    remote: "https://github.com/acme/orphan.git",
  });
  // Detach orphan from the default test team so it sits in OTHER_GROUP.
  await store.q.update(store.t.project).set({ team_name: null }).where(eq(store.t.project.id, "orphan"));
  return { db, store };
}

describe("team metadata on alerts, status, and realtime snapshot", () => {
  test("computeAlerts populates team for item, PR, stale branch, main-red, schedule, and credential alerts", async () => {
    const { store } = await seedProjects();
    const now = "2026-12-16T12:00:00.000Z";
    const tenDaysAgo = "2026-12-06T12:00:00.000Z";

    // Rule 2 (aging): slash team, teamless project (OTHER_GROUP), and no project (null).
    const slashAging = await createItem(store, { type: "task", title: "slash aging", projectId: "omnislash", priority: 2 });
    const orphanAging = await createItem(store, { type: "task", title: "orphan aging", projectId: "orphan", priority: 2 });
    const projectlessAging = await createItem(store, { type: "task", title: "projectless aging", priority: 2 });

    // Rule 4 (blocked): personal team.
    const personalBlocked = await createItem(store, { type: "task", title: "personal blocked", projectId: "budget", priority: 2 });
    await setBlocked(store, personalBlocked, "open", "waiting on bank", "bank");

    // Rule 1 (PR unreviewed): item with no project_id whose PR URL resolves via repo remote to slash.
    const prItem = await createItem(store, { type: "task", title: "ready PR", priority: 2 });
    await store.q.update(store.t.item).set({ status: "ready" }).where(eq(store.t.item.id, prItem));
    await store.q
      .update(store.t.taskDetail)
      .set({ pr_url: "https://github.com/slashsuite/omnislash/pull/77" })
      .where(eq(store.t.taskDetail.item_id, prItem));

    for (const id of [slashAging, orphanAging, projectlessAging, personalBlocked, prItem]) {
      await store.q.update(store.t.item).set({ updated_at: tenDaysAgo }).where(eq(store.t.item.id, id));
    }

    // Rule 3 (stale branch): slash repo, teamless repo, and unknown repo.
    await store.q.insert(store.t.event).values([
      {
        ts: tenDaysAgo,
        source: "github",
        type: "pr_synced",
        payload: JSON.stringify({ pr: "slashsuite/omnislash#10", branch_age_days: 9, merged_at: null }),
      },
      {
        ts: tenDaysAgo,
        source: "github",
        type: "pr_synced",
        payload: JSON.stringify({ pr: "acme/orphan#4", branch_age_days: 9, merged_at: null }),
      },
      {
        ts: tenDaysAgo,
        source: "github",
        type: "pr_synced",
        payload: JSON.stringify({ pr: "unknown/repo#9", branch_age_days: 9, merged_at: null }),
      },
    ]);

    // Rule 12 (main red): personal repo + unmatched repo.
    await store.q.insert(store.t.ciMainNotice).values([
      {
        run_id: "1001",
        repo: "acme/budget",
        workflow_id: "wf-1",
        workflow: "CI",
        conclusion: "failure",
        sha: "abcdef1",
        run_url: "https://github.com/acme/budget/actions/runs/1001",
        target: "sentinel-personal",
        told_at: tenDaysAgo,
        recovered_at: null,
      },
      {
        run_id: "1002",
        repo: "unknown/repo",
        workflow_id: "wf-2",
        workflow: "CI",
        conclusion: "failure",
        sha: "abcdef2",
        run_url: "https://github.com/unknown/repo/actions/runs/1002",
        target: null,
        told_at: tenDaysAgo,
        recovered_at: null,
      },
    ]);

    // Rule 13 (schedule failing): role job (team: slash) and command job (team: null).
    const at = new Date("2026-12-10T08:00:00.000Z");
    const roleJob = await createScheduledJob(store, {
      name: "slash-daily",
      schedule_kind: "interval",
      schedule_expr: "1h",
      target_kind: "role",
      team: "slash",
      role: "architect",
      prompt: "check queue",
    }, at);
    const cmdJob = await createScheduledJob(store, {
      name: "backup-cmd",
      schedule_kind: "interval",
      schedule_expr: "1h",
      target_kind: "command",
      command: "echo ok",
    }, at);
    await store.q.insert(store.t.scheduledJobRun).values([
      { job_id: roleJob.id, started_at: "2026-12-15T01:00:00.000Z", finished_at: "2026-12-15T01:01:00.000Z", status: "failed", exit_code: 1 },
      { job_id: roleJob.id, started_at: "2026-12-15T02:00:00.000Z", finished_at: "2026-12-15T02:01:00.000Z", status: "failed", exit_code: 1 },
      { job_id: cmdJob.id, started_at: "2026-12-15T01:00:00.000Z", finished_at: "2026-12-15T01:01:00.000Z", status: "failed", exit_code: 1 },
      { job_id: cmdJob.id, started_at: "2026-12-15T02:00:00.000Z", finished_at: "2026-12-15T02:01:00.000Z", status: "failed", exit_code: 1 },
    ]);

    // Rule 11 (credential invalid): global -> team null.
    await store.q.insert(store.t.credentialCheck).values({
      name: "github",
      checked_at: tenDaysAgo,
      ok: 0,
      detail: "401 bad token",
    });

    const alerts = await computeAlerts(store, { now, focusProject: null });
    const byKey = new Map(alerts.map((a) => [a.key, a.team]));

    expect(byKey.get(`pr_unreviewed:slashsuite/omnislash#77`)).toBe("slash");
    expect(byKey.get(`aging:${slashAging}`)).toBe("slash");
    expect(byKey.get(`aging:${orphanAging}`)).toBe(OTHER_GROUP);
    expect(byKey.get(`aging:${projectlessAging}`)).toBeNull();
    expect(byKey.get(`blocked:${personalBlocked}`)).toBe("personal");
    expect(byKey.get(`stale_branch:slashsuite/omnislash#10`)).toBe("slash");
    expect(byKey.get(`stale_branch:acme/orphan#4`)).toBe(OTHER_GROUP);
    expect(byKey.get(`stale_branch:unknown/repo#9`)).toBeNull();
    expect(byKey.get(`main_red:acme/budget:wf-1`)).toBe("personal");
    expect(byKey.get(`main_red:unknown/repo:wf-2`)).toBeNull();
    expect(byKey.get(`schedule_failing:slash-daily`)).toBe("slash");
    expect(byKey.get(`schedule_failing:backup-cmd`)).toBeNull();
    expect(byKey.get(`credential_invalid:github`)).toBeNull();

    // Realtime snapshot computes total alertCount and per-team alertCountsByTeam.
    const snap = await snapshotFrom(store, noFrontier);
    expect(snap.alertCount).toBe(alerts.length);
    expect(snap.alertCountsByTeam).toEqual({
      slash: 4,
      personal: 2,
      [OTHER_GROUP]: 2,
    });
  });

  test("buildStatus attaches team to focus items and needs_review agents", async () => {
    const { store } = await seedProjects();
    const slashItem = await createItem(store, { type: "task", title: "slash focus", projectId: "omnislash", priority: 2 });
    const orphanItem = await createItem(store, { type: "task", title: "orphan focus", projectId: "orphan", priority: 2 });
    const bareItem = await createItem(store, { type: "task", title: "bare focus", priority: 2 });
    await setTodayRank(store, slashItem, 1);
    await setTodayRank(store, orphanItem, 2);
    await setTodayRank(store, bareItem, 3);

    await registerAgent(store, { id: "a-slash", ticket: slashItem, branch: "b1", status: "needs-human", note: "check 1", ttlS: 900 });
    await registerAgent(store, { id: "a-orphan", ticket: orphanItem, branch: "b2", status: "needs-human", note: "check 2", ttlS: 900 });
    await registerAgent(store, { id: "a-bare", ticket: null, branch: "b3", status: "needs-human", note: "check 3", ttlS: 900 });

    const status = await buildStatus(store, noFrontier);
    expect(status.focus.map((f) => [f.title, f.team])).toEqual([
      ["slash focus", "slash"],
      ["orphan focus", OTHER_GROUP],
      ["bare focus", null],
    ]);
    const reviewTeams = new Map(status.needs_review.map((a) => [a.id, a.team]));
    expect(reviewTeams.get("a-slash")).toBe("slash");
    expect(reviewTeams.get("a-orphan")).toBe(OTHER_GROUP);
    expect(reviewTeams.get("a-bare")).toBeNull();
  });
});
