// The good-night lock end to end: `ob night` on a local store and over the in-process API. Every case gets its own
// $HOME, so this machine's ~/.cache/ob-good-night never leaks in and two API clients really are two machines.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { freshDbPath, migratedDbPath, runCli, type CliResult, addProject } from "../../../apps/cli/test/helpers.ts";
import { syncAwait } from "../../../apps/cli/test/sync-await.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { dumpReplicaBytes, expectedFingerprint, gunzip, replicaPath, replicaToken } from "../../../apps/cli/src/replica.ts";
import type { RemoteExec } from "../../../apps/cli/src/remote.ts";
import { reclaimSpinoffs } from "../../cli-coord/src/commands/spinoff.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { queryItems } from "../../../apps/cli/src/items.ts";
import { endNight, nightLine, nightTime, readNightLock, refuseRemoteAtNight, startNight, writeNightFile } from "../../../apps/cli/src/night.ts";
import { nightLockPath } from "../../../apps/cli/src/role-deliver.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { loadScopedTokens, sha256Hex } from "../../../apps/cli/src/api/scoped-tokens.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";

const HOUR = 3_600_000;
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "ob-night-lock-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let prevHome: string | undefined;
let prevRetry: string | undefined;
const paths: string[] = [];

beforeEach(() => {
  prevHome = process.env.HOME;
  prevRetry = process.env.OB_API_RETRY_MS;
  process.env.HOME = freshHome();
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  if (prevRetry === undefined) delete process.env.OB_API_RETRY_MS;
  else process.env.OB_API_RETRY_MS = prevRetry;
  for (const p of paths.splice(0)) for (const f of [p, `${p}-wal`, `${p}-shm`]) rmSync(f, { force: true });
});

function freshHome(): string {
  return mkdtempSync(join(scratch, "home-"));
}

/** Run with $HOME set to `home` for this one command. */
async function as<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return await fn();
  } finally {
    process.env.HOME = saved;
  }
}

interface Local {
  run(args: string[]): Promise<CliResult>;
  store: Store;
  path: string;
}

async function local(): Promise<Local> {
  const p = freshDbPath();
  paths.push(p);
  const store = sqliteStoreFor(openDb(p, { create: true }));
  const run = (args: string[]) => runCli(p, args);
  expect((await addProject(run, "proj", "--kind", "side")).code).toBe(0);
  return { run, store, path: p };
}

async function addTask(run: Local["run"], title = "a task"): Promise<string> {
  const r = await run(["add", title, "--project", "proj", "-q"]);
  expect(r.code).toBe(0);
  return r.out.trim();
}

async function statusOf(run: Local["run"], id: string): Promise<string> {
  const r = await run(["show", id, "--json"]);
  expect(r.code).toBe(0);
  return (JSON.parse(r.out) as { status: string }).status;
}

async function decisions(store: Store): Promise<number> {
  return (await queryItems(store, { type: "decision" })).length;
}

async function untilOf(store: Store): Promise<string> {
  const { lock } = await readNightLock(store);
  expect(lock).not.toBeNull();
  return lock!.until;
}

describe("ob night on a local store", () => {
  test("start locks, status answers 0 with the line, and the file mirror is written", async () => {
    const h = await local();
    const start = await h.run(["night", "start"]);
    expect(start.code).toBe(0);
    const until = await untilOf(h.store);
    expect(start.out.trim()).toBe(nightLine({ until }));
    expect(existsSync(nightLockPath(process.env.HOME!))).toBe(true);

    const status = await h.run(["night", "status"]);
    expect(status.code).toBe(0);
    expect(status.out.trim()).toBe(nightLine({ until }));

    const json = await h.run(["night", "status", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toMatchObject({ locked: true, until });
  });

  test("a lock whose end time is past reads as off: status exits 1", async () => {
    const h = await local();
    const past = new Date(Date.now() - 3 * HOUR);
    await startNight(h.store, { until: new Date(past.getTime() + HOUR).toISOString(), host: "desk", now: past });
    const status = await h.run(["night", "status"]);
    expect(status.code).toBe(1);
    expect(status.out.trim()).toBe("Good night is off.");
    expect(await readNightLock(h.store)).toEqual({ lock: null, recorded: true });
  });

  test("while locked, close, deploy run and spinoff drain are refused and change nothing; add still works", async () => {
    const h = await local();
    const id = await addTask(h.run);
    expect((await h.run(["night", "start"])).code).toBe(0);
    const until = await untilOf(h.store);

    for (const [args, words] of [[["close", id], "close"], [["deploy", "run"], "deploy run"], [["spinoff", "drain"], "spinoff drain"]] as const) {
      const r = await h.run([...args]);
      expect(r.code, words).toBe(1);
      expect(r.err, words).toContain(`ob ${words} is off for the night. ${nightLine({ until }).replace(" Go to sleep.", "")}`);
    }
    expect(await statusOf(h.run, id)).not.toBe("done");

    const added = await addTask(h.run, "a thought for the morning");
    expect(added).not.toBe("");
  });

  test("night end without --urgent is refused and the lock stays on", async () => {
    const h = await local();
    expect((await h.run(["night", "start"])).code).toBe(0);
    const r = await h.run(["night", "end"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('ob night end --urgent "<why>"');
    expect((await readNightLock(h.store)).lock).not.toBeNull();
    expect(existsSync(nightLockPath(process.env.HOME!))).toBe(true);
  });

  test("night end --urgent with a project ends it, prints the why, records one decision and drops the file", async () => {
    const h = await local();
    expect((await h.run(["night", "start"])).code).toBe(0);
    const before = await decisions(h.store);
    const r = await h.run(["night", "end", "--urgent", "prod is down", "--project", "proj"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("Good night ended early: prod is down");
    expect((await readNightLock(h.store)).lock).toBeNull();
    expect(await decisions(h.store)).toBe(before + 1);
    expect(existsSync(nightLockPath(process.env.HOME!))).toBe(false);
    expect((await h.run(["night", "status"])).code).toBe(1);
  });

  test("an empty --urgent is a usage error", async () => {
    const h = await local();
    expect((await h.run(["night", "start"])).code).toBe(0);
    const r = await h.run(["night", "end", "--urgent", "  ", "--project", "proj"]);
    expect(r.code).toBe(2);
    expect((await readNightLock(h.store)).lock).not.toBeNull();
  });

  test("--urgent with no project to record it on is a usage error naming --project; nothing changes", async () => {
    const h = await local();
    expect((await h.run(["night", "start"])).code).toBe(0);
    const before = await decisions(h.store);
    // The test runs inside a checkout, where the project would be inferred from the cwd, so it passes an empty one.
    const r = await h.run(["night", "end", "--urgent", "prod is down", "--project", ""]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--project");
    expect((await readNightLock(h.store)).lock).not.toBeNull();
    expect(await decisions(h.store)).toBe(before);
  });

  test("a start with an earlier end while locked is refused and the old end stays", async () => {
    const h = await local();
    await startNight(h.store, { until: new Date(Date.now() + 10 * HOUR).toISOString(), host: "desk" });
    const was = await untilOf(h.store);
    const soon = new Date(Date.now() + HOUR + 60_000);
    const hhmm = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`;
    const r = await h.run(["night", "start", "--until", hhmm]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("it can only move later");
    expect(await untilOf(h.store)).toBe(was);
  });

  test("status and next open with the line while locked and not when off; status --json carries night_lock", async () => {
    const h = await local();
    await addTask(h.run);
    for (const cmd of ["status", "next"]) {
      const r = await h.run([cmd]);
      expect(r.code, cmd).toBe(0);
      expect(r.out, cmd).not.toContain("Good night is on");
    }
    expect(JSON.parse((await h.run(["status", "--json"])).out).night_lock).toBeNull();

    expect((await h.run(["night", "start"])).code).toBe(0);
    const until = await untilOf(h.store);
    for (const cmd of ["status", "next"]) {
      const r = await h.run([cmd]);
      expect(r.code, cmd).toBe(0);
      expect(r.out.trimStart().split("\n")[0], cmd).toBe(nightLine({ until }));
    }
    expect(JSON.parse((await h.run(["status", "--json"])).out).night_lock).toEqual({ until });
  });
});

describe("refuseRemoteAtNight (a remote_host client)", () => {
  const until = new Date(Date.now() + 5 * HOUR).toISOString();
  const silent: Pick<RemoteExec, "capture"> = { capture: () => ({ code: 255, connectionFailed: true, stdout: "", stderr: "" }) };
  const answering = (body: unknown): Pick<RemoteExec, "capture"> => ({ capture: () => ({ code: 0, connectionFailed: false, stdout: JSON.stringify(body), stderr: "" }) });
  const guard = (exec: Pick<RemoteExec, "capture">, replica: () => Database | null, home: string, warn: (l: string) => void = () => {}) =>
    refuseRemoteAtNight({ command: "close", args: ["APP-1"], host: "ob@server", exec, replica, warn, home });

  test("the server's answer decides over a replica and a file that both say otherwise", async () => {
    const home = freshHome();
    writeNightFile(until, home);
    await guard(answering({ locked: false, until: null }), () => { throw new Error("the replica is not read"); }, home);
    await expect(guard(answering({ locked: true, until }), () => null, freshHome())).rejects.toThrow("ob close is off for the night");
  });

  test("a server that cannot answer leaves a lock in the replica to refuse", async () => {
    const p = migratedDbPath();
    paths.push(p);
    await startNight(sqliteStoreFor(openDb(p)), { until, host: "desk" });
    await expect(guard(silent, () => openDb(p), freshHome())).rejects.toThrow("ob close is off for the night");
  });

  test("a replica that cannot be read warns and leaves the file to decide", async () => {
    const warnings: string[] = [];
    const home = freshHome();
    writeNightFile(until, home);
    const broken = () => new Database(":memory:");
    await expect(guard(silent, broken, home, (l) => warnings.push(l))).rejects.toThrow("ob close is off for the night");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith("warning: could not read the good-night lock: ");
  });

  test("no replica on disk: the file decides and nothing warns", async () => {
    const warnings: string[] = [];
    const home = freshHome();
    writeNightFile(until, home);
    await expect(guard(silent, () => null, home, (l) => warnings.push(l))).rejects.toThrow("ob close is off for the night");
    expect(warnings).toEqual([]);
  });

  test("a lock ended early in the replica wins over a stale file on this machine", async () => {
    const h = await local();
    await startNight(h.store, { until, host: "desk" });
    await endNight(h.store, { why: "a prod fire", project: "proj" });
    const home = freshHome();
    writeNightFile(until, home);
    await guard(silent, () => openDb(h.path), home);
  });
});

/** A server reached over the injected ssh seam: it answers from its own database, and records every argv. */
interface FakeServer extends RemoteExec {
  calls: string[][];
  store: Store;
  db: Database;
  path: string;
}

function fakeServer(): FakeServer {
  const path = migratedDbPath();
  paths.push(path);
  const db = openDb(path);
  const server: FakeServer = {
    calls: [],
    db,
    path,
    store: sqliteStoreFor(db),
    stream(_host, argv) {
      server.calls.push(argv);
      return { code: 0, connectionFailed: false };
    },
    capture(_host, argv) {
      server.calls.push(argv);
      const ok = (value: unknown) => ({ code: 0, connectionFailed: false, stdout: JSON.stringify(value), stderr: "" });
      if (argv[0] === "night" && argv[1] === "status") {
        const lock = syncAwait(readNightLock(server.store)).lock;
        return ok({ locked: lock !== null, until: lock?.until ?? null, started_host: lock?.started_host ?? null });
      }
      if (argv[0] === "replica" && argv[1] === "token") return ok(replicaToken(path));
      if (argv[0] === "spinoff" && argv[1] === "reclaim") return ok({ reclaimed: syncAwait(reclaimSpinoffs(db)) });
      return ok({});
    },
    fetch(_host, argv) {
      server.calls.push(argv);
      return { code: 0, connectionFailed: false, stderr: "", bytes: dumpReplicaBytes(db) };
    },
  };
  return server;
}

/** A client whose `remote_host` is the fake server; `replica` seeds its replica from the server as it is now. */
async function remoteClient(server: FakeServer, replica: boolean): Promise<string> {
  // Its own directory: the replica sits beside the database, and a shared temp dir would hand it to other tests.
  const p = migratedDbPath(join(mkdtempSync(join(scratch, "client-")), "omnislash.sqlite"));
  const db = openDb(p);
  await setConfig(db, "remote_host", "ob@server");
  db.close();
  expectedFingerprint(p);
  if (replica) await Bun.write(replicaPath(p), gunzip(dumpReplicaBytes(server.db)));
  return p;
}

describe("the good-night lock on a remote_host client, through run()", () => {
  const until = new Date(Date.now() + 5 * HOUR).toISOString();
  const offForTheNight = /ob (close|spinoff drain) is off for the night/;
  const crossed = (server: FakeServer, cmd: string, sub?: string) =>
    server.calls.some((c) => c[0] === cmd && (sub === undefined || c[1] === sub));

  test("close and spinoff drain are refused while the server is locked, even from a replica that predates the lock", async () => {
    const server = fakeServer();
    expect((await addProject((a) => runCli(server.path, a), "proj", "--kind", "side")).code).toBe(0);
    // Seeded before the lock, and not dirty: the replica says nothing of it.
    const p = await remoteClient(server, true);
    await startNight(server.store, { until, host: "desk" });

    const close = await runCli(p, ["close", "APP-1"], { exec: server });
    expect(close.code).toBe(1);
    expect(close.err).toMatch(offForTheNight);
    expect(crossed(server, "close")).toBe(false);

    const drain = await runCli(p, ["spinoff", "drain", "--all"], { exec: server });
    expect(drain.code).toBe(1);
    expect(drain.err).toMatch(offForTheNight);
    expect(crossed(server, "spinoff", "reclaim")).toBe(false);
  });

  test("once the server is unlocked, close crosses the wire and spinoff drain runs", async () => {
    const server = fakeServer();
    expect((await addProject((a) => runCli(server.path, a), "proj", "--kind", "side")).code).toBe(0);
    await startNight(server.store, { until, host: "desk" });
    // The replica still holds the lock; the server's end of it is what counts.
    const p = await remoteClient(server, true);
    await endNight(server.store, { why: "a prod fire", project: "proj" });

    const close = await runCli(p, ["close", "APP-1"], { exec: server });
    expect(close.err).not.toMatch(offForTheNight);
    expect(close.code).toBe(0);
    expect(crossed(server, "close")).toBe(true);

    const drain = await runCli(p, ["spinoff", "drain", "--all"], { exec: server });
    expect(drain.err).not.toMatch(offForTheNight);
    expect(drain.code).toBe(0);
    expect(crossed(server, "spinoff", "reclaim")).toBe(true);
  });
});

describe("ob night over the API", () => {
  const BASE = "https://ob.example.test";
  const TOKEN = "night-admin-token-that-is-long-enough";
  const ALICE = "alice-scoped-token-0123456789abcdef0123456789";

  async function serve(families = ["items", "next", "projects", "night"]) {
    const p = freshDbPath();
    paths.push(p);
    const store = sqliteStoreFor(openDb(p, { create: true }));
    const tokens = join(scratch, `tokens-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(tokens, JSON.stringify([{ user: "alice", sha256: sha256Hex(ALICE), projects: ["proj"], families }]));
    chmodSync(tokens, 0o600);
    const api = createObApi({
      store: async () => store,
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
      scopedTokens: () => loadScopedTokens(tokens),
    });
    const forward = (nightDown: boolean): ApiTransport => async (req) => {
      if (nightDown && new URL(req.url).pathname === `${OB_API_PREFIX}/night`) throw new Error("connect ECONNREFUSED 127.0.0.1:8787");
      const res = await api(new Request(req.url.replace(BASE, "http://api-host.local"), { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
      return { status: res.status, body: await res.text() };
    };
    const client = (nightDown = false) => (args: string[]) => runCli(freshDbPath(), args, { api: { base: BASE, token: TOKEN, transport: forward(nightDown) } });
    const run = client();
    expect((await addProject(run, "proj", "--kind", "side")).code).toBe(0);
    return { api, store, run, client };
  }

  test("a lock started on one machine holds on another that has no file", async () => {
    const { store, run } = await serve();
    const id = await addTask(run);
    const laptop = freshHome();
    const server = freshHome();
    expect((await as(laptop, () => run(["night", "start"]))).code).toBe(0);
    const until = await untilOf(store);
    expect(existsSync(nightLockPath(server))).toBe(false);

    const status = await as(server, () => run(["night", "status"]));
    expect(status.code).toBe(0);
    expect(status.out.trim()).toBe(nightLine({ until }));
    const close = await as(server, () => run(["close", id]));
    expect(close.code).toBe(1);
    expect(close.err).toContain("ob close is off for the night");
    expect(await statusOf(run, id)).not.toBe("done");
  });

  test("a scoped token with the night family may read the lock and may not start it", async () => {
    const { api } = await serve();
    const call = (method: string, path: string, body?: unknown) =>
      api(new Request(`http://api-host.local${OB_API_PREFIX}${path}`, { method, headers: { authorization: `Bearer ${ALICE}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    expect((await call("GET", "/night")).status).toBe(200);
    const start = await call("POST", "/night/start", { until: new Date(Date.now() + HOUR).toISOString(), host: "desk" });
    expect(start.status).toBe(403);
    expect((await call("POST", "/night/end", { why: "x", project: "proj" })).status).toBe(403);
  });

  test("a token minted before the night family existed still reads the lock, and still may not start it", async () => {
    const { api } = await serve(["items", "next", "projects"]);
    const call = (method: string, path: string, body?: unknown) =>
      api(new Request(`http://api-host.local${OB_API_PREFIX}${path}`, { method, headers: { authorization: `Bearer ${ALICE}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    expect((await call("GET", "/night")).status).toBe(200);
    expect((await call("POST", "/night/start", { until: new Date(Date.now() + HOUR).toISOString(), host: "desk" })).status).toBe(403);
  });

  test("a refused end or start names the end time in this machine's timezone, not the server's", async () => {
    const { api, store, run } = await serve();
    await startNight(store, { until: new Date(Date.now() + 10 * HOUR).toISOString(), host: "desk" });
    const until = await untilOf(store);
    // The server's refusal carries the ISO time; only the client turns it into a wall time.
    const raw = await api(new Request(`http://api-host.local${OB_API_PREFIX}/night/end`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ why: null, project: null }) }));
    expect(raw.status).toBe(409);
    expect(await raw.text()).toContain(until);
    const end = await run(["night", "end"]);
    expect(end.code).toBe(1);
    expect(end.err).toContain(`good night runs until ${nightTime(until)}.`);
    expect(end.err).not.toContain(until);
    const soon = new Date(Date.now() + HOUR + 60_000);
    const hhmm = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`;
    const start = await run(["night", "start", "--until", hhmm]);
    expect(start.code).toBe(1);
    expect(start.err).toContain(`good night already runs until ${nightTime(until)};`);
    expect(start.err).not.toContain(until);
  });

  test("a lock read that fails warns and the command runs", async () => {
    process.env.OB_API_RETRY_MS = "0";
    const { run, client } = await serve();
    const id = await addTask(run);
    const r = await client(true)(["close", id]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("warning: could not read the good-night lock");
    expect(await statusOf(run, id)).toBe("done");
  });
});
