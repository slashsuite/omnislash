import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNight, type NightBackend, type NightCtx } from "../src/commands/night.ts";
import { UsageError } from "../src/errors.ts";
import { T3Error, type T3ScheduledTask, type T3SendInput } from "../src/t3/client.ts";
import type { T3Seam } from "../src/t3/dispatch.ts";
import { goodNightMessage, scheduledBeforeLock, t3Night } from "../src/t3/night.ts";

// `ob t3 night` and the scheduled-task list `ob night start` prints, on a fake T3 seam. No live T3.

const UNTIL = "2026-12-06T06:00:00.000Z";
const NOW = new Date("2026-12-05T21:00:00.000Z");

interface Fake {
  seam: T3Seam;
  delivered: T3SendInput[];
  sends: T3SendInput[];
  unreachable: boolean;
  hang: boolean;
}

function task(id: string, o: Partial<T3ScheduledTask> = {}): T3ScheduledTask {
  return { scheduledTaskId: id, title: id, enabled: true, projectId: "p1", nextRunAt: "2026-12-05T23:00:00.000Z", ...o };
}

function fake(tasks: Record<string, T3ScheduledTask[]> = {}, withTool = true): Fake {
  const f: Fake = { seam: undefined as unknown as T3Seam, delivered: [], sends: [], unreachable: false, hang: false };
  const seen = new Set<string>();
  const threads = [
    { threadId: "me", projectId: "p1", title: "me" },
    { threadId: "a", projectId: "p1", title: "A builder" },
    { threadId: "b", projectId: "p2", title: "B architect" },
  ];
  const no = async (): Promise<never> => {
    throw new Error("not used");
  };
  f.seam = {
    projects: async () => {
      if (f.unreachable) throw new T3Error("unreachable", "T3 is not running");
      if (f.hang) await new Promise(() => {});
      return [
        { id: "p1", title: "omnislash", workspaceRoot: "/r/a" },
        { id: "p2", title: "hackcove", workspaceRoot: "/r/b" },
      ];
    },
    ...(withTool ? { scheduledTasks: async (projectId: string) => tasks[projectId] ?? [] } : {}),
    capabilities: no,
    list: async (o) => ({
      projectId: o.projectId ?? "",
      threads: threads.filter((t) => t.projectId === o.projectId).map((t) => ({ ...t, status: "idle", latestRunId: null, providerInstanceId: "c", model: "m", settled: false, parentThreadId: null })),
      nextCursor: null,
    }),
    read: async (id) => {
      const t = threads.find((x) => x.threadId === id)!;
      return { thread: { ...t, status: "idle", settled: false, archived: false, parentThreadId: null } as never, recentRuns: [], items: [], nextPosition: 0, hasMore: false };
    },
    launch: no,
    pin: no,
    unpin: no,
    disableAutoSettle: no,
    rename: no,
    settle: no,
    interrupt: no,
    send: async (input) => {
      f.sends.push(input);
      if (input.clientRequestId && seen.has(input.clientRequestId)) return;
      if (input.clientRequestId) seen.add(input.clientRequestId);
      f.delivered.push(input);
    },
    queue: no,
    queueCancel: no,
    wait: no,
  };
  return f;
}

const savedTz = process.env.TZ;
const savedHome = process.env.HOME;
let home = "";
beforeAll(() => {
  process.env.TZ = "Europe/Amsterdam";
  home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "t3-night-"));
  process.env.HOME = home;
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe("ob t3 night", () => {
  test("with the lock on it queues the fixed note to every active thread but the caller's own", async () => {
    const f = fake();
    const r = await t3Night({ until: UNTIL, self: "me", seam: f.seam, now: NOW });
    expect(f.delivered.map((s) => s.threadId).sort()).toEqual(["a", "b"]);
    expect(f.delivered.every((s) => s.mode === "queue")).toBe(true);
    expect(f.delivered[0]!.message).toContain(goodNightMessage(UNTIL, NOW));
    expect(goodNightMessage(UNTIL, NOW)).toBe(
      "Good night is on until Sun 07:00. Stop at the next checkpoint and end your turn; a run that wakes before then ends its turn at once (skills/ob-good-night).",
    );
    expect(r.rows.find((x) => x.threadId === "me")?.action).toBe("skipped");
    expect(r.sent).toBe(2);
  });

  test("a re-run delivers once per thread", async () => {
    const f = fake();
    await t3Night({ until: UNTIL, self: "me", seam: f.seam, now: NOW });
    await t3Night({ until: UNTIL, self: "me", seam: f.seam, now: NOW });
    expect(f.sends.length).toBe(4);
    expect(f.delivered.length).toBe(2);
  });

  test("with the lock off it refuses naming ob night start and sends nothing", async () => {
    const f = fake();
    const p = t3Night({ until: null, self: "me", seam: f.seam });
    await expect(p).rejects.toBeInstanceOf(UsageError);
    await expect(t3Night({ until: null, seam: f.seam })).rejects.toThrow("ob night start");
    expect(f.sends.length).toBe(0);
  });

  test("--dry-run sends nothing and the report carries the same recipients", async () => {
    const f = fake();
    const r = await t3Night({ until: UNTIL, self: "me", seam: f.seam, dryRun: true, now: NOW });
    expect(f.sends.length).toBe(0);
    expect(r.recipients).toBe(2);
    expect(JSON.parse(JSON.stringify(r)).rows.filter((x: { action: string }) => x.action === "would-send").length).toBe(2);
  });
});

describe("scheduled tasks before the lock ends", () => {
  const tasks = {
    p1: [
      task("due", { title: "watchdog", nextRunAt: "2026-12-05T23:00:00.000Z" }),
      task("after", { nextRunAt: "2026-12-06T06:00:00.000Z" }),
      task("off", { enabled: false }),
      task("none", { nextRunAt: null }),
    ],
    p2: [task("early", { projectId: "p2", title: "sweep", nextRunAt: "2026-12-05T22:00:00.000Z" })],
  };

  test("only enabled tasks due before the end, soonest first, across every project", async () => {
    const r = await scheduledBeforeLock(UNTIL, { seam: fake(tasks).seam });
    expect(r).toEqual([
      { id: "early", title: "sweep", project: "hackcove", nextRunAt: "2026-12-05T22:00:00.000Z" },
      { id: "due", title: "watchdog", project: "omnislash", nextRunAt: "2026-12-05T23:00:00.000Z" },
    ]);
  });

  test("a T3 that does not answer within the timeout throws rather than stalls", async () => {
    const f = fake(tasks);
    f.hang = true;
    await expect(scheduledBeforeLock(UNTIL, { seam: f.seam, timeoutMs: 20 })).rejects.toThrow("did not list");
  });

  test("a T3 without the tool is a named failure", async () => {
    await expect(scheduledBeforeLock(UNTIL, { seam: fake(tasks, false).seam })).rejects.toThrow("list_scheduled_tasks");
  });
});

describe("ob night start prints the scheduled list", () => {
  let out: string[] = [];
  let err: string[] = [];
  const spies: Array<{ mockRestore(): void }> = [];
  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore();
  });
  function capture() {
    out = [];
    err = [];
    spies.push(spyOn(console, "log").mockImplementation((t: unknown) => void out.push(String(t))));
    spies.push(spyOn(process.stderr, "write").mockImplementation(((t: unknown) => (err.push(String(t)), true)) as never));
  }
  function backend(scheduled: NonNullable<NightBackend["scheduled"]>): NightBackend {
    return {
      read: async () => ({ lock: null, recorded: false }) as never,
      start: async (input) => ({ lock: { until: UNTIL, started_host: input.host }, replaced_until: null }) as never,
      end: async () => ({ ended: false, lock_was: null }) as never,
      scheduled,
    };
  }
  const due = [{ id: "t1", title: "watchdog", project: "omnislash", nextRunAt: "2026-12-05T23:00:00.000Z" }];

  test("human: the lock line, then each due task and the line saying the skill pauses them", async () => {
    capture();
    const ctx: NightCtx = { args: ["start"], flags: {}, mode: "human" as never };
    await runNight(ctx, backend(async () => due));
    const text = out.join("\n");
    expect(text).toContain("watchdog");
    expect(text).toContain("t1");
    expect(text).toContain("schedule_task enabled: false");
    expect(ctx.exit).toBeUndefined();
  });

  test("T3 unreachable: one warning line, exit 0", async () => {
    capture();
    const ctx: NightCtx = { args: ["start"], flags: {}, mode: "human" as never };
    await runNight(ctx, backend(async () => { throw new T3Error("unreachable", "T3 is not running"); }));
    expect(err.filter((l) => l.includes("scheduled T3 tasks")).length).toBe(1);
    expect(ctx.exit).toBeUndefined();
    expect(out.join("\n")).not.toContain("Scheduled T3 tasks");
  });

  test("--json carries a scheduled array", async () => {
    capture();
    const ctx: NightCtx = { args: ["start"], flags: {}, mode: "json" };
    await runNight(ctx, backend(async () => due));
    const j = JSON.parse(out.join("\n"));
    expect(j.locked).toBe(true);
    expect(j.scheduled).toEqual(due);
  });
});
