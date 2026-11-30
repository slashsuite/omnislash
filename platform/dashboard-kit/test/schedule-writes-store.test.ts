// OS-315: the four schedule writes against a real SQLite store, each checked for what it changes and what it leaves.
// The guard tests (writes-guard.test.ts) never open a store, so a wrapper calling the wrong core write passed them.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createScheduledJob, getScheduledJob, updateScheduledJob } from "../../../apps/cli/src/scheduled-jobs.ts";
import * as writes from "../src/server/writes.ts";

const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "ob-schedule-writes-"));
let store: Store;
let n = 0;
afterAll(async () => {
  await store?.close();
  rmSync(dir, { recursive: true, force: true });
});

const MADE = new Date("2026-11-20T09:00:00.000Z");
beforeEach(async () => {
  await store?.close();
  store = await openStore({ kind: "sqlite", path: join(dir, `ob-${n++}.sqlite`), create: true });
  // A daily job made long ago: its stored next time is in the past of MADE's day, far from now.
  await createScheduledJob(store, { name: "nightly", schedule_kind: "interval", schedule_expr: "1d", target_kind: "command", command: "echo ok" }, MADE);
});

const ctx = (): writes.WriteContext => ({
  request: new Request("http://127.0.0.1:5197/_serverFn/write", { method: "POST", headers: { "sec-fetch-site": "same-origin" } }),
  store: async () => store,
});

test("pause clears enabled and keeps the next time", async () => {
  const before = (await getScheduledJob(store, "nightly"))!;
  const res = await writes.pauseSchedule(ctx(), "nightly");
  expect(res.ok).toBe(true);
  const after = (await getScheduledJob(store, "nightly"))!;
  expect(after.enabled).toBe(false);
  expect(after.next_run_at).toBe(before.next_run_at);
});

test("resume sets enabled and recomputes the next time from now", async () => {
  await updateScheduledJob(store, "nightly", { enabled: false }, MADE);
  const res = await writes.resumeSchedule(ctx(), "nightly");
  expect(res.ok).toBe(true);
  const after = (await getScheduledJob(store, "nightly"))!;
  expect(after.enabled).toBe(true);
  expect(Date.parse(after.next_run_at!)).toBeGreaterThan(Date.now());
});

test("run now moves only the next time, to now, on an enabled job", async () => {
  const before = (await getScheduledJob(store, "nightly"))!;
  const clicked = Date.now();
  const res = await writes.runScheduleNow(ctx(), "nightly");
  expect(res.ok).toBe(true);
  const after = (await getScheduledJob(store, "nightly"))!;
  expect(after.enabled).toBe(true);
  expect(after.next_run_at).not.toBe(before.next_run_at);
  expect(Math.abs(Date.parse(after.next_run_at!) - clicked)).toBeLessThan(5_000);
  expect(after.schedule_expr).toBe(before.schedule_expr);
});

test("run now on a paused job is refused and leaves it paused", async () => {
  await updateScheduledJob(store, "nightly", { enabled: false }, MADE);
  const before = (await getScheduledJob(store, "nightly"))!;
  const res = await writes.runScheduleNow(ctx(), "nightly");
  expect(res).toMatchObject({ ok: false });
  if (!res.ok) expect(res.error).toContain("is paused");
  const after = (await getScheduledJob(store, "nightly"))!;
  expect(after.enabled).toBe(false);
  expect(after.next_run_at).toBe(before.next_run_at);
});

test("delete removes the job, and the fresh list it returns is empty", async () => {
  const res = await writes.deleteSchedule(ctx(), "nightly");
  expect(res).toEqual({ ok: true, schedules: [] });
  expect(await getScheduledJob(store, "nightly")).toBeNull();
});
