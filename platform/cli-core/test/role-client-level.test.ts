// A role-run write from a client older than the server's role rules is refused, so an old machine cannot end a run it
// cannot see. Fresh SQLite files, the API in process.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX, ROLE_CLIENT_LEVEL } from "../../../apps/cli/src/api/contract.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { worktreeRepoOf } from "../../../apps/cli/src/t3/dispatch.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";

const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const TOKEN = "test-token-do-not-log";
const BASE = "http://api-host.local";

const paths: string[] = [];
let fake: FakeT3Install | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
  for (const p of paths.splice(0)) for (const f of [p, `${p}-wal`, `${p}-shm`]) rmSync(f, { force: true });
});

function t3(): FakeT3Install {
  fake = installFakeT3([REPO]);
  return fake;
}

interface Harness {
  s: Store;
  post(path: string, body: unknown): Promise<{ status: number; body: any }>;
  get(path: string): Promise<{ status: number; body: any }>;
  transport: ApiTransport;
}

/** A store with team `t` and the API over it. */
async function setup(): Promise<Harness> {
  const path = freshDbPath();
  paths.push(path);
  const s = asStore(openDb(path, { create: true }));
  expect((await runCli(path, ["t3", "team", "add", "t"])).code).toBe(0);
  const api = createObApi({ store: async () => s, token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }) });
  const send = async (method: string, p: string, body?: unknown) => {
    const res = await api(
      new Request(`${BASE}${OB_API_PREFIX}${p}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const transport: ApiTransport = async (req) => {
    const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
    return { status: res.status, body: await res.text() };
  };
  return { s, post: (p, b) => send("POST", p, b), get: (p) => send("GET", p), transport };
}

async function runRows(s: Store) {
  return s.q.select().from(s.t.roleRun);
}

async function openRun(s: Store): Promise<number> {
  const now = new Date().toISOString();
  const [run] = await s.q
    .insert(s.t.roleRun)
    .values({ team: "t", role: "architect", thread_id: "thread-role", t3_host: "http://t3.local", started_at: now, last_activity_at: now })
    .returning({ id: s.t.roleRun.id });
  return run!.id;
}

function expectTooOld(res: { status: number; body: any }, sent: string): void {
  expect(res.status, JSON.stringify(res.body)).toBe(426);
  expect(res.body.error.code).toBe("client_too_old");
  expect(res.body.error.message).toContain(`role client level ${sent}, the server needs ${ROLE_CLIENT_LEVEL}`);
  expect(res.body.error.message).toContain("pull --ff-only");
  expect(res.body.error.message).toContain("Nothing was changed.");
}

const START = { role: "architect", t3_host: "http://t3.local" };

describe("a role-run write from an old client", () => {
  test("a start with no role_client is refused and writes no run", async () => {
    const h = await setup();
    expectTooOld(await h.post("/teams/t/runs", START), "none");
    expect(await runRows(h.s)).toEqual([]);
  });

  test("a start with role_client 0 is refused and writes no run", async () => {
    const h = await setup();
    expectTooOld(await h.post("/teams/t/runs", { ...START, role_client: 0 }), "0");
    expect(await runRows(h.s)).toEqual([]);
  });

  test("an end with no role_client is refused and the run stays open", async () => {
    const h = await setup();
    const id = await openRun(h.s);
    expectTooOld(await h.post(`/teams/t/runs/${id}`, { end_reason: "gone" }), "none");
    const [run] = await h.s.q.select().from(h.s.t.roleRun).where(eq(h.s.t.roleRun.id, id));
    expect(run!.ended_at).toBeNull();
  });

  test("an update carrying missing_since from the level before this one is refused and the run is not marked", async () => {
    const h = await setup();
    const id = await openRun(h.s);
    expectTooOld(await h.post(`/teams/t/runs/${id}`, { missing_since: new Date().toISOString(), role_client: ROLE_CLIENT_LEVEL - 1 }), String(ROLE_CLIENT_LEVEL - 1));
    const [run] = await h.s.q.select().from(h.s.t.roleRun).where(eq(h.s.t.roleRun.id, id));
    expect(run!.missing_since).toBeNull();
  });

  test("a read with no level still answers", async () => {
    const h = await setup();
    await openRun(h.s);
    const res = await h.get("/teams/t/runs");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe("a role-run write from a current client", () => {
  test("a start and an end with the current level work", async () => {
    const h = await setup();
    const started = await h.post("/teams/t/runs", { ...START, role_client: ROLE_CLIENT_LEVEL });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const [run] = await runRows(h.s);
    const ended = await h.post(`/teams/t/runs/${run!.id}`, { end_reason: "gone", role_client: ROLE_CLIENT_LEVEL });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    const [after] = await runRows(h.s);
    expect(after!.ended_at).not.toBeNull();
  });

  test("missing_since is set by an update and cleared by null", async () => {
    const h = await setup();
    const id = await openRun(h.s);
    const at = "2026-12-11T10:00:00.000Z";
    const set = await h.post(`/teams/t/runs/${id}`, { missing_since: at, role_client: ROLE_CLIENT_LEVEL });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.run.missing_since).toBe(at);
    const cleared = await h.post(`/teams/t/runs/${id}`, { missing_since: null, role_client: ROLE_CLIENT_LEVEL });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.run.missing_since).toBeNull();
    const garbage = await h.post(`/teams/t/runs/${id}`, { missing_since: "x", role_client: ROLE_CLIENT_LEVEL });
    expect(garbage.status).toBe(400);
    const [run] = await runRows(h.s);
    expect(run!.missing_since).toBeNull();
  });

  test("ob role start over the API sends the level and opens the run", async () => {
    const h = await setup();
    t3();
    const clientDb = freshDbPath();
    paths.push(clientDb);
    const res = await runCli(clientDb, ["role", "start", "t", "architect"], { api: { base: BASE, token: TOKEN, transport: h.transport } });
    expect(res.code, res.err + res.out).toBe(0);
    const rows = await runRows(h.s);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ended_at).toBeNull();
  });
});
