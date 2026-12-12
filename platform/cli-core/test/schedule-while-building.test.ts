// `ob schedule add --while-building`: a repeating role job that fires only while its team has a build in flight (a row
// launching, building or handed off). Fresh SQLite files, the API in process.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import { freshDbPath, runCli, addProject } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createScheduledJob, getScheduledJob, listScheduledJobRuns, runScheduledJobNow, tickScheduledJobs, updateScheduledJob, type ScheduledJob } from "../../../apps/cli/src/scheduled-jobs.ts";
import { waitsOnOwner } from "../../../apps/cli/src/team-rows.ts";
import { renderSchedules } from "../../../apps/cli/src/commands/role-tick.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const NEXT = "2026-12-07T11:00:00.000Z";
const HOST = "desk";
const ROLE_JOB = { schedule_kind: "interval", schedule_expr: "1h", target_kind: "role", team: "core", role: "architect", prompt: "Check the builds" };

const paths: string[] = [];
afterEach(() => {
  for (const p of paths.splice(0)) for (const f of [p, `${p}-wal`, `${p}-shm`]) rmSync(f, { force: true });
});

/** Team core with project alpha, team other with project beta. */
async function setup(): Promise<{ path: string; s: Store }> {
  const path = freshDbPath();
  paths.push(path);
  const s = asStore(openDb(path, { create: true }));
  for (const [team, project] of [["core", "alpha"], ["other", "beta"]] as const) {
    expect((await addProject((a) => runCli(path, a), project, "--kind", "side")).code).toBe(0);
    expect((await runCli(path, ["t3", "team", "add", team, "--projects", project])).code).toBe(0);
  }
  return { path, s };
}

async function row(s: Store, repo: string, status: string, extra: { phase?: string; verdict?: string } = {}): Promise<void> {
  const at = NOW.toISOString();
  await s.q.insert(s.t.spinoff).values({ ticket_ref: "APP-12", repo, branch: "app-12", worktree: "/wt/app-12", mode: "interactive", brief: "b", status, launcher: "t3", request_at: at, ...extra });
}

async function expectFired(s: Store): Promise<void> {
  const r = await tickScheduledJobs(s, { host: HOST, now: NOW });
  expect(r.fired.map((f) => f.name)).toEqual(["watchdog"]);
  expect(r.skipped).toEqual([]);
  expect(await inbox(s)).toHaveLength(1);
}

/** The job, added an hour before NOW, so due at NOW. */
function dueJob(s: Store, flagged: boolean): Promise<ScheduledJob> {
  return createScheduledJob(s, { ...ROLE_JOB, name: "watchdog", ...(flagged ? { only_while_building: true } : {}) }, new Date(NOW.getTime() - 3_600_000));
}

async function inbox(s: Store): Promise<unknown[]> {
  return s.q.select().from(s.t.roleMessage).where(eq(s.t.roleMessage.from_actor, "schedule"));
}

async function expectSkipped(s: Store): Promise<void> {
  const r = await tickScheduledJobs(s, { host: HOST, now: NOW });
  expect(r.fired).toEqual([]);
  expect(r.skipped).toEqual([{ job_id: expect.any(Number), name: "watchdog", due_at: NOW.toISOString(), next_run_at: NEXT, reason: "no-build" }]);
  expect(renderSchedules({ ...r, host: HOST, night_locked: false, commands: [], error: null })).toEqual([`role tick schedule: skipped watchdog with no build in flight; next ${NEXT}`]);
  expect(await inbox(s)).toEqual([]);
  expect(await getScheduledJob(s, "watchdog")).toMatchObject({ enabled: true, next_run_at: NEXT, last_run_at: NOW.toISOString(), last_status: "skipped" });
  expect((await listScheduledJobRuns(s, "watchdog")).runs[0]).toMatchObject({ status: "skipped", host: HOST, output_tail: "no build in flight: skipped", role_message_id: null });
}

describe("a due --while-building job", () => {
  test("with no row in flight sends nothing and moves to its next time", async () => {
    const { s } = await setup();
    await dueJob(s, true);
    await expectSkipped(s);
  });

  for (const [what, repo, status] of [
    ["a queued row", "alpha", "pending"],
    ["a landed row", "alpha", "landed"],
    ["another team's building row", "beta", "launched"],
  ] as const) {
    test(`with only ${what} sends nothing`, async () => {
      const { s } = await setup();
      await row(s, repo, status);
      await dueJob(s, true);
      await expectSkipped(s);
    });
  }

  for (const [what, status] of [
    ["launching", "launching"],
    ["building", "launched"],
    ["handed-off", "ready-for-gate"],
  ] as const) {
    test(`with a ${what} row sends its prompt`, async () => {
      const { s } = await setup();
      await row(s, "alpha", status);
      await dueJob(s, true);
      const r = await tickScheduledJobs(s, { host: HOST, now: NOW });
      expect(r.fired.map((f) => f.name)).toEqual(["watchdog"]);
      expect(r.skipped).toEqual([]);
      expect(await inbox(s)).toHaveLength(1);
    });
  }

  test("with only a handed-off row in the owner's merge call sends nothing", async () => {
    const { s } = await setup();
    await row(s, "alpha", "ready-for-gate", { phase: "owner_merge_call" });
    await dueJob(s, true);
    await expectSkipped(s);
  });

  test("with only a building row whose verdict is needs-human sends nothing", async () => {
    const { s } = await setup();
    await row(s, "alpha", "launched", { verdict: "needs-human" });
    await dueJob(s, true);
    await expectSkipped(s);
  });

  test("with a row in the owner's merge call and a building row with no verdict sends its prompt", async () => {
    const { s } = await setup();
    await row(s, "alpha", "ready-for-gate", { phase: "owner_merge_call" });
    await row(s, "alpha", "launched");
    await dueJob(s, true);
    await expectFired(s);
  });

  test("with a handed-off needs-human row still in gating sends its prompt", async () => {
    const { s } = await setup();
    await row(s, "alpha", "ready-for-gate", { phase: "gating", verdict: "needs-human" });
    await dueJob(s, true);
    await expectFired(s);
  });

  test("with another team's row in the owner's merge call and a building row here sends its prompt", async () => {
    const { s } = await setup();
    await row(s, "beta", "ready-for-gate", { phase: "owner_merge_call" });
    await row(s, "alpha", "launched");
    await dueJob(s, true);
    await expectFired(s);
  });

  test("made due by a run now is checked the same way", async () => {
    const { s } = await setup();
    await createScheduledJob(s, { ...ROLE_JOB, name: "watchdog", only_while_building: true }, NOW);
    await runScheduledJobNow(s, "watchdog", NOW);
    await expectSkipped(s);
  });

  test("under the good-night lock is skipped for good night, build or not", async () => {
    const { s } = await setup();
    await row(s, "alpha", "launched");
    await dueJob(s, true);
    const r = await tickScheduledJobs(s, { host: HOST, now: NOW, night_locked: true });
    expect(r.skipped).toEqual([{ job_id: expect.any(Number), name: "watchdog", due_at: NOW.toISOString(), next_run_at: NEXT }]);
    expect((await listScheduledJobRuns(s, "watchdog")).runs[0]!.output_tail).toBe("good night: skipped");
  });
});

test("a row waits on the owner only in the owner's merge call or building with a needs-human verdict", () => {
  expect(waitsOnOwner({ status: "ready-for-gate", phase: "owner_merge_call" })).toBe(true);
  expect(waitsOnOwner({ status: "launching", verdict: "needs-human" })).toBe(true);
  expect(waitsOnOwner({ status: "launched", verdict: "needs-human" })).toBe(true);
  expect(waitsOnOwner({ status: "ready-for-gate", phase: "gating", verdict: "needs-human" })).toBe(false);
  expect(waitsOnOwner({ status: "launched", phase: "owner_merge_call" })).toBe(false);
  expect(waitsOnOwner({ status: "pending", verdict: "needs-human" })).toBe(false);
});

test("a job without the flag fires with no build in flight", async () => {
  const { s } = await setup();
  expect((await dueJob(s, false)).only_while_building).toBe(false);
  expect((await tickScheduledJobs(s, { host: HOST, now: NOW })).fired).toHaveLength(1);
  expect(await inbox(s)).toHaveLength(1);
});

const TARGET = ["--team", "core", "--role", "architect", "--prompt", "Check"];

test("the flag is refused on a command job and with --once, on add and on an edit", async () => {
  const { path, s } = await setup();
  const cmd = await runCli(path, ["schedule", "add", "a", "--every", "1h", "--cmd", "true", "--while-building"]);
  expect(cmd.code).not.toBe(0);
  expect(cmd.err).toContain("not a command job");
  const once = await runCli(path, ["schedule", "add", "b", "--once", "2099-01-01T00:00:00Z", ...TARGET, "--while-building"]);
  expect(once.code).not.toBe(0);
  expect(once.err).toContain("not --once");
  expect(await getScheduledJob(s, "a")).toBeNull();
  expect(await getScheduledJob(s, "b")).toBeNull();
  await dueJob(s, true);
  await expect(updateScheduledJob(s, "watchdog", { schedule_kind: "once", schedule_expr: "2099-01-01T00:00:00Z" })).rejects.toThrow("not --once");
});

test("the flag survives the API: add, show, an unrelated edit and an edit that turns it off; left out, it is off", async () => {
  const { s } = await setup();
  const token = "test-token-do-not-log";
  const base = "http://api-host.local";
  const api = createObApi({ store: async () => s, token: () => ({ token, path: "/nowhere/.ob_api_token", reason: null, message: null }) });
  const transport: ApiTransport = async (req) => {
    const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
    return { status: res.status, body: await res.text() };
  };
  const clientDb = freshDbPath();
  paths.push(clientDb);
  const client = (args: string[]) => runCli(clientDb, ["schedule", ...args], { api: { base, token, transport } });
  const line = "fires only while its team has a build in flight";

  const added = await client(["add", "watchdog", "--cron", "0 * * * *", ...TARGET, "--while-building", "--json"]);
  expect(added.code).toBe(0);
  expect((JSON.parse(added.out) as ScheduledJob).only_while_building).toBe(true);
  expect((await client(["show", "watchdog"])).out).toContain(line);
  expect((await client(["pause", "watchdog"])).code).toBe(0);
  expect((await getScheduledJob(s, "watchdog"))!.only_while_building).toBe(true);

  const post = async (path: string, body: unknown): Promise<ScheduledJob> => {
    const res = await api(new Request(`${base}${OB_API_PREFIX}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(res.ok).toBe(true);
    return (await res.json()) as ScheduledJob;
  };
  await post("/schedules/watchdog", { only_while_building: false });
  expect((await getScheduledJob(s, "watchdog"))!.only_while_building).toBe(false);
  expect((await client(["show", "watchdog"])).out).not.toContain(line);
  // An older client does not send the field.
  await post("/schedules", { ...ROLE_JOB, name: "older" });
  expect((await getScheduledJob(s, "older"))!.only_while_building).toBe(false);
});
