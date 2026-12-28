// Every project belongs to a team: project add needs --team, an existing name keeps its team, ob add never
// registers a project, team move/leave/rm keep every project in a team, and `ob t3 doctor` names a project in no team.
// The local half runs on a throwaway SQLite store; the API half sends the CLI's requests through the real server.
import { ensureTracker } from "../../../apps/cli/src/scoping-plan.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { projectsInNoTeam } from "../../../apps/cli/src/team.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

async function withApi(fn: (deps: { api: { base: string; token: string; transport: ApiTransport } }, store: Store) => Promise<void>): Promise<void> {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const obApi = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
  });
  const transport: ApiTransport = async (req) => {
    const res = await obApi(
      new Request(req.url.replace(BASE, "http://api-host.local"), {
        method: req.method,
        headers: req.headers,
        ...(req.body === undefined ? {} : { body: req.body }),
      }),
    );
    return { status: res.status, body: await res.text() };
  };
  try {
    await fn({ api: { base: BASE, token: TOKEN, transport } }, store);
  } finally {
    await store.close?.();
  }
}

/** A fresh store with the teams named made. */
async function fresh(...teams: string[]): Promise<string> {
  const dbPath = freshDbPath();
  openDb(dbPath, { create: true }).close();
  for (const t of teams) expect((await runCli(dbPath, ["t3", "team", "add", t])).code).toBe(0);
  return dbPath;
}

async function teamOf(run: (a: string[]) => Promise<{ out: string }>, id: string): Promise<string | null | undefined> {
  const rows = JSON.parse((await run(["project", "list", "--json"])).out) as Array<{ id: string; team_name: string | null }>;
  return rows.find((p) => p.id === id)?.team_name;
}

/** The doctor's "teams" stage, read from `ob t3 doctor --json`. */
async function teamsStage(run: (a: string[]) => Promise<{ out: string }>): Promise<{ stage: string; ok: boolean; detail: string; remedy?: string }> {
  const report = JSON.parse((await run(["t3", "doctor", "--json"])).out) as { stages: Array<{ stage: string; ok: boolean; detail: string; remedy?: string }> };
  const stage = report.stages.find((s) => s.stage === "teams");
  expect(stage).toBeDefined();
  return stage!;
}

// T3 is unreachable in every doctor test: nothing listens on port 1.
let prevT3: string | undefined;
beforeEach(() => {
  prevT3 = process.env.T3_BASE_URL;
  process.env.T3_BASE_URL = "http://127.0.0.1:1";
});
afterEach(() => {
  if (prevT3 === undefined) delete process.env.T3_BASE_URL;
  else process.env.T3_BASE_URL = prevT3;
});

describe("project add needs a team, local", () => {
  test("without --team it exits 2 naming --team; an unknown team exits 2 naming team list; with a team it is a member", async () => {
    const dbPath = await fresh("slash");
    const missing = await runCli(dbPath, ["project", "add", "pixel", "--kind", "side"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("requires --team");
    const unknown = await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "nope"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("ob t3 team list");
    expect(await teamOf((a) => runCli(dbPath, a), "pixel")).toBeUndefined();
    expect((await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "slash"])).code).toBe(0);
    expect(JSON.parse((await runCli(dbPath, ["t3", "team", "show", "slash", "--json"])).out).members).toEqual(["pixel"]);
  });

  test("an existing name: same team prints its id, another team exits 1 naming team move, a project in no team joins", async () => {
    const dbPath = await fresh("slash", "omni");
    expect((await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "slash"])).code).toBe(0);
    const same = await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "slash"]);
    expect(same.code).toBe(0);
    expect(same.out).toContain("pixel");
    const other = await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "omni"]);
    expect(other.code).toBe(1);
    expect(other.err).toContain("ob t3 team move");
    expect(await teamOf((a) => runCli(dbPath, a), "pixel")).toBe("slash");
    const db = openDb(dbPath);
    db.query("UPDATE project SET group_name = NULL WHERE id = 'pixel'").run();
    db.close();
    expect((await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "omni"])).code).toBe(0);
    expect(await teamOf((a) => runCli(dbPath, a), "pixel")).toBe("omni");
  });

  test("ob add with an unknown --project or --repo exits 2 naming project add and registers nothing", async () => {
    const dbPath = await fresh("slash");
    expect((await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "slash"])).code).toBe(0);
    const before = (await runCli(dbPath, ["project", "list", "--json"])).out;
    for (const flag of ["--project", "--repo"]) {
      const r = await runCli(dbPath, ["add", "a thing", flag, "ghost"]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("ob project add ghost --kind <k> --team <team>");
    }
    expect((await runCli(dbPath, ["project", "list", "--json"])).out).toBe(before);
    expect(JSON.parse((await runCli(dbPath, ["list", "--json"])).out)).toEqual([]);
  });

  test("move to an unknown team or of an unknown project is refused and changes nothing", async () => {
    const dbPath = await fresh("slash");
    expect((await runCli(dbPath, ["project", "add", "pixel", "--kind", "side", "--team", "slash"])).code).toBe(0);
    expect((await runCli(dbPath, ["t3", "team", "move", "pixel", "nope"])).code).not.toBe(0);
    expect((await runCli(dbPath, ["t3", "team", "move", "ghost", "slash"])).code).not.toBe(0);
    expect(await teamOf((a) => runCli(dbPath, a), "pixel")).toBe("slash");
  });

  test("add, move, a refused leave and a refused rm --force leave no project in no team", async () => {
    const dbPath = await fresh("slash", "omni");
    for (const p of ["pixel", "flake"]) expect((await runCli(dbPath, ["project", "add", p, "--kind", "side", "--team", "slash"])).code).toBe(0);
    expect((await runCli(dbPath, ["t3", "team", "move", "pixel", "omni"])).code).toBe(0);
    const left = await runCli(dbPath, ["t3", "team", "leave", "flake"]);
    expect(left.code).toBe(1);
    expect(left.err).toContain("ob t3 team move");
    const rm = await runCli(dbPath, ["t3", "team", "rm", "slash", "--force"]);
    expect(rm.code).toBe(1);
    const db = openDb(dbPath);
    try {
      expect(await projectsInNoTeam(db)).toEqual([]);
    } finally {
      db.close();
    }
    expect(await teamOf((a) => runCli(dbPath, a), "flake")).toBe("slash");
  });
});

describe("ob t3 doctor teams stage, local", () => {
  test("passes when every active project is in a team, fails listing one in no team, ignores an archived one", async () => {
    const dbPath = await fresh("slash");
    const run = (a: string[]) => runCli(dbPath, a);
    for (const p of ["pixel", "loose", "old"]) expect((await run(["project", "add", p, "--kind", "side", "--team", "slash"])).code).toBe(0);
    expect((await teamsStage(run)).ok).toBe(true);
    const db = openDb(dbPath);
    db.query("UPDATE project SET group_name = NULL WHERE id = 'old'").run();
    db.query("UPDATE project SET status = 'archived' WHERE id = 'old'").run();
    db.close();
    expect((await teamsStage(run)).ok).toBe(true);
    const db2 = openDb(dbPath);
    db2.query("UPDATE project SET group_name = NULL WHERE id = 'loose'").run();
    db2.close();
    const failed = await teamsStage(run);
    expect(failed.ok).toBe(false);
    expect(failed.detail).toBe("in no team: loose");
    expect(failed.remedy).toContain("ob t3 team move");
  });
});

describe("teams over the API", () => {
  test("project add with no or an unknown team is refused (exit 2), move moves, and the doctor stage reads team_name", async () => {
    await withApi(async (deps, store) => {
      const run = (args: string[]) => runCli(freshDbPath(), args, deps);
      expect((await run(["t3", "team", "add", "slash"])).code).toBe(0);
      expect((await run(["t3", "team", "add", "omni"])).code).toBe(0);
      expect((await run(["project", "add", "pixel", "--kind", "side"])).code).toBe(2);
      expect((await run(["project", "add", "pixel", "--kind", "side", "--team", "nope"])).code).toBe(2);
      expect(await teamOf(run, "pixel")).toBeUndefined();
      for (const p of ["pixel", "loose", "old"]) expect((await run(["project", "add", p, "--kind", "side", "--team", "slash"])).code).toBe(0);
      expect((await run(["project", "add", "pixel", "--kind", "side", "--team", "omni"])).code).toBe(1);
      expect((await run(["t3", "team", "move", "pixel", "omni"])).code).toBe(0);
      expect(await teamOf(run, "pixel")).toBe("omni");
      expect((await run(["t3", "team", "move", "pixel", "nope"])).code).not.toBe(0);
      expect((await run(["t3", "team", "move", "ghost", "omni"])).code).not.toBe(0);

      expect((await teamsStage(run)).ok).toBe(true);
      await store.q.update(store.t.project).set({ team_name: null, status: "archived" }).where(eq(store.t.project.id, "old"));
      expect((await teamsStage(run)).ok).toBe(true);
      await store.q.update(store.t.project).set({ team_name: null }).where(eq(store.t.project.id, "loose"));
      const failed = await teamsStage(run);
      expect(failed.ok).toBe(false);
      expect(failed.detail).toBe("in no team: loose");
    });
  });

  // Over the API the server refuses the unknown project with 400 before any insert, and the client exits 2.
  test("ob add with an unknown --project exits 2 naming project add and registers nothing", async () => {
    await withApi(async (deps) => {
      const run = (args: string[]) => runCli(freshDbPath(), args, deps);
      const added = await run(["add", "a thing", "--project", "ghost"]);
      expect(added.code).toBe(2);
      expect(added.err).toContain("ob project add ghost --kind <k> --team <team>");
      expect(await teamOf(run, "ghost")).toBeUndefined();
    });
  });
});

test("store and API doctors exempt only exact internal Scoping trackers", async () => {
  await withApi(async (deps, store) => {
    const run = (args: string[]) => runCli(freshDbPath(), args, deps);
    const p = store.t.project;
    await ensureTracker(store, "live");
    await ensureTracker(store, "test");
    expect(await projectsInNoTeam(store)).toEqual([]);
    expect((await teamsStage(run)).ok).toBe(true);
    await store.q.update(p).set({ display_name: "Other" }).where(eq(p.id, "jasper-live"));
    await store.q.update(p).set({ status: "paused" }).where(eq(p.id, "jasper-test"));
    expect(await projectsInNoTeam(store)).toEqual(["jasper-live", "jasper-test"]);
    expect((await teamsStage(run)).detail).toBe("in no team: jasper-live, jasper-test");
  });
});
