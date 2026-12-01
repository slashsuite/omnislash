// `ob inflight`: every live builder and every live `ticket:` and `repo:` lease, with its project, the user who
// dispatched it, the thread it came from and its age. Locally against fresh SQLite databases; no network.
import { describe, expect, test } from "bun:test";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { registerProject } from "../../../apps/cli/src/project.ts";
import { acquireLease } from "../src/lease.ts";
import { enqueueSpinoff, type SpinoffRow } from "../src/commands/spinoff.ts";
import { builderIdOf } from "../src/clean-repo.ts";
import { composeInflight, formatInflightAge, projectOfRef, type Inflight } from "../src/inflight.ts";

type Db = ReturnType<typeof openDb>;

async function ticket(db: Db, project: string): Promise<string> {
  const id = await createItem(db, { type: "task", title: "A ticket", projectId: project });
  return (await getItem(db, id))!.ref!;
}

/** Alpha (AL) and beta (BE), each with a live builder holding its ticket and repo leases. */
async function seed(): Promise<{ path: string; al: string; be: string; owner: string }> {
  const path = freshDbPath();
  const db = openDb(path);
  await registerProject(db, { name: "alpha", kind: "side", key: "AL" });
  await registerProject(db, { name: "beta", kind: "side", key: "BE" });
  const al = await ticket(db, "alpha");
  const be = await ticket(db, "beta");
  const owner = await ticket(db, "alpha");
  const a = await enqueueSpinoff(db, { ticketRef: al, repo: "alpha", branch: "al-1", mode: "agent", brief: "b", dispatchedBy: "alice", dispatcherThreadId: "thread-a" });
  const b = await enqueueSpinoff(db, { ticketRef: be, repo: "beta", branch: "be-1", mode: "agent", brief: "b", dispatchedBy: "bob", dispatcherThreadId: "thread-b" });
  await enqueueSpinoff(db, { ticketRef: owner, repo: "alpha", branch: "al-2", mode: "agent", brief: "b" });
  const rowOf = (r: unknown) => ((r as { row?: SpinoffRow }).row ?? (r as SpinoffRow));
  await acquireLease(db, `ticket:${al}`, builderIdOf(rowOf(a)), 3600);
  await acquireLease(db, "repo:alpha", builderIdOf(rowOf(a)), 3600);
  await acquireLease(db, `ticket:${be}`, builderIdOf(rowOf(b)), 3600);
  await acquireLease(db, "repo:beta", builderIdOf(rowOf(b)), 3600);
  await acquireLease(db, `ticket:${owner}`, "architect-x", 3600);
  await acquireLease(db, "cpu:browser", "someone", 3600);
  db.close();
  return { path, al, be, owner };
}

async function inflight(path: string, args: string[] = []): Promise<Inflight> {
  const r = await runCli(path, ["inflight", "--json", ...args]);
  expect(r.code, r.err).toBe(0);
  return JSON.parse(r.out) as Inflight;
}

describe("ob inflight (local)", () => {
  test("lists both projects' builders and their ticket and repo leases, with user, thread and age", async () => {
    const { path, al, be, owner } = await seed();
    const v = await inflight(path);
    expect(v.rows.map((r) => r.ticket).sort()).toEqual([al, be, owner].sort());
    const a = v.rows.find((r) => r.ticket === al)!;
    expect(a).toMatchObject({ project: "AL", user: "alice", thread: "thread-a" });
    expect(typeof a.age_s).toBe("number");
    expect(v.rows.find((r) => r.ticket === owner)).toMatchObject({ project: "AL", user: "owner", thread: null });
    expect(v.rows.find((r) => r.ticket === be)).toMatchObject({ project: "BE", user: "bob", thread: "thread-b" });

    const byRes = new Map(v.leases.map((l) => [l.resource, l]));
    expect([...byRes.keys()].sort()).toEqual([`ticket:${al}`, `ticket:${be}`, `ticket:${owner}`, "repo:alpha", "repo:beta"].sort());
    expect(byRes.get("repo:alpha")).toMatchObject({ class: "repo", project: "AL", user: "alice", thread: "thread-a" });
    expect(byRes.get(`ticket:${be}`)).toMatchObject({ class: "ticket", project: "BE", user: "bob", thread: "thread-b" });
    // An architect's hold has no live row behind it, so no user or thread.
    expect(byRes.get(`ticket:${owner}`)).toMatchObject({ holder: "architect-x", project: "AL", user: null, thread: null });
    for (const e of [...v.rows, ...v.leases]) expect(Object.keys(e)).toEqual(expect.arrayContaining(["project", "user", "thread", "age_s"]));
  });

  test("--project narrows to that project's entries, by key or name; an unknown one is a usage error", async () => {
    const { path, be } = await seed();
    for (const name of ["alpha", "al"]) {
      const v = await inflight(path, ["--project", name]);
      expect(v.rows.length).toBe(2);
      expect(v.rows.every((r) => r.project === "AL")).toBe(true);
      expect(v.leases.every((l) => l.project === "AL")).toBe(true);
      expect(v.leases.map((l) => l.resource)).not.toContain(`ticket:${be}`);
      expect(v.leases.map((l) => l.resource)).not.toContain("repo:beta");
    }
    const r = await runCli(path, ["inflight", "--project", "gamma"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("no project 'gamma'");
  });

  test("the text listing shows both sections; an empty store says nothing is in flight", async () => {
    const { path, al } = await seed();
    const r = await runCli(path, ["inflight"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("builders (3)");
    expect(r.out).toContain("leases (5)");
    expect(r.out).toContain(al);
    const empty = freshDbPath();
    openDb(empty).close();
    const e = await runCli(empty, ["inflight"]);
    expect(e.out.trim()).toBe("nothing in flight");
  });
});

describe("composeInflight", () => {
  const projects = [{ id: "alpha", name: "alpha", key: "AL" }, { id: "beta", name: "beta", key: "BE" }];
  const row = (over: Partial<SpinoffRow>): SpinoffRow =>
    ({ id: 1, ticket_ref: "AL-1", status: "launched", branch: "al-1", repo: "alpha", trial_leg: null, dispatched_by: null, dispatcher_thread_id: null, launched_at: null, request_at: "2026-12-01T00:00:00.000Z", ...over }) as unknown as SpinoffRow;
  const now = Date.parse("2026-12-01T01:00:00.000Z");

  test("drops finished rows, expired leases and other lease classes; ages from launched_at, else request_at", () => {
    const v = composeInflight({
      spinoffs: [row({}), row({ id: 2, status: "landed" }), row({ id: 3, launched_at: "2026-12-01T00:30:00.000Z" })],
      leases: [
        { resource: "ticket:AL-1", holder: "x", acquired_at: "2026-12-01T00:59:00.000Z", ttl_s: 60, heartbeat_at: null, expired: true },
        { resource: "cpu:browser", holder: "x", acquired_at: "2026-12-01T00:59:00.000Z", ttl_s: 60, heartbeat_at: null, expired: false },
        { resource: "repo:gone", holder: "x", acquired_at: "2026-12-01T00:59:00.000Z", ttl_s: 60, heartbeat_at: null, expired: false },
      ] as never,
      projects,
      nowMs: now,
    });
    expect(v.rows.map((r) => [r.id, r.age_s])).toEqual([[1, 3600], [3, 1800]]);
    expect(v.leases).toEqual([{ resource: "repo:gone", class: "repo", holder: "x", project: "gone", user: null, thread: null, age_s: 60 }]);
  });

  test("a ref maps to its project by prefix in any case, a trial leg's -b stripped; no match is null", () => {
    expect(projectOfRef("al-7", projects)?.id).toBe("alpha");
    expect(projectOfRef("BE-7-b", projects)?.id).toBe("beta");
    expect(projectOfRef("ZZ-7", projects)).toBeNull();
    expect(projectOfRef("1234", projects)).toBeNull();
  });

  test("--project drops entries with no project", () => {
    const v = composeInflight({ spinoffs: [row({ ticket_ref: "ZZ-1" })], leases: [], projects, nowMs: now, only: projects[0]! });
    expect(v.rows).toEqual([]);
  });

  test("ages read as seconds, minutes, hours and days", () => {
    expect([null, 5, 125, 7300, 200000].map(formatInflightAge)).toEqual(["-", "5s", "2m", "2h", "2d"]);
  });
});
