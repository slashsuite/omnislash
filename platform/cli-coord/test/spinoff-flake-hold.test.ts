// A machine hold for flake work: while a machine is held, a flake dispatch, a claim, a retake and a flake:slot take
// on it refuse, naming the rule, and every flake launch prompt names the hold. In-process against fresh SQLite
// databases, a fake T3 and a faked shell: no network and no live store. The machine names are made up.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeRepoDir, freshDb, freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem, editItem } from "../../../apps/cli/src/items.ts";
import { PRIORITY_FLAKE, PRIORITY_MEDIUM } from "../../../apps/cli/src/priority.ts";
import { asStore, sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { enqueue as apiEnqueue } from "../../../apps/cli/src/api/handlers.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { loadScopedTokens, sha256Hex } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { __setThisHost, withLaunchHost, flakeHoldFor, liftFlakeHold, listFlakeHolds, setFlakeHold } from "../../../apps/cli/src/flake-hold.ts";
import { registerAgent } from "../src/agent.ts";
import { acquireLease, acquireLeases, liveHold } from "../src/lease.ts";
import {
  __setSh,
  claimSpinoffRow,
  enqueueSpinoff,
  listSpinoffs,
  markSpinoffReady,
  markSpinoffResumed,
  markSpinoffSentBack,
  remoteSpinoffSteps,
  spinoffAskFor,
  type SpinoffRow,
} from "../src/commands/spinoff.ts";
import { __setFlakeBoxPresent, FLAKE_SLOT_KEY } from "../src/spinoff-flake.ts";

const HELD = "held-box";
const ALIAS = "held-box-tail";
const RULE = "No flake work on this box for now";
const REFUSAL = `not dispatched: flake work is held on ${HELD}: ${RULE}. Nothing was queued. The owner lifts it with 'ob flake lift ${HELD}'`;
const SENTENCE = `Flake work is held on ${HELD} (also ${ALIAS}): ${RULE}. Do not run, loop or load anything on it, by ssh or otherwise.`;

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function seams(host = "free-box"): void {
  cleanup.push(__setSh(() => ({ ok: true, err: "", out: "" })));
  cleanup.push(__setFlakeBoxPresent(() => true));
  cleanup.push(__setThisHost(host));
}

type Db = ReturnType<typeof freshDb>;

async function ticket(db: Parameters<typeof createItem>[0], priority: number): Promise<string> {
  const id = await createItem(db, { type: "task", title: "A ticket", body: "## Drilled\n- read\n\n## Done when\n- a test" });
  await editItem(db, id, { priority });
  return id;
}

const hold = (db: Parameters<typeof setFlakeHold>[0]) => setFlakeHold(db, { machine: HELD, aliases: [ALIAS], reason: RULE, by: "owner@desk" });

// ---------------------------------------------------------------------------------------------------------
// The CLI dispatch, through the real `ob spinoff <ref>` handler.

async function withDb<T>(dbPath: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = openDb(dbPath);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

async function dispatch(dbPath: string, repo: string, id: string, ...extra: string[]) {
  const t3 = installFakeT3([repo]);
  const wt = mkdtempSync(join(tmpdir(), "ob-flake-hold-"));
  try {
    const r = await runCli(dbPath, ["spinoff", id, "--repo", repo, "--branch", `build-${id}`, "--worktree", wt, "--brief", "b", "--no-check", "test", ...extra]);
    return { ...r, launches: t3.launches };
  } finally {
    t3.restore();
    rmSync(wt, { recursive: true, force: true });
  }
}

const rowCount = async (dbPath: string): Promise<number> => JSON.parse((await runCli(dbPath, ["spinoff", "list", "--json"])).out).length;

describe("ob flake hold, holds and lift", () => {
  test("hold lists the machine and its aliases, holds prints it, lift clears it", async () => {
    seams();
    const dbPath = freshDbPath();
    expect((await runCli(dbPath, ["flake", "holds"])).out).toContain("No machine is held for flake work.");

    const set = await runCli(dbPath, ["flake", "hold", HELD, "--reason", RULE, "--alias", ALIAS, "--alias", "10.0.0.9"]);
    expect(set.code).toBe(0);
    expect(set.out).toContain(`Flake work is held on ${HELD} (also ${ALIAS}, 10.0.0.9): ${RULE}`);
    expect(set.out).toContain(`ob flake lift ${HELD}`);

    const list = JSON.parse((await runCli(dbPath, ["flake", "holds", "--json"])).out);
    expect(list.holds).toHaveLength(1);
    expect(list.holds[0]).toMatchObject({ machine: HELD, aliases: [ALIAS, "10.0.0.9"], reason: RULE });

    const lift = await runCli(dbPath, ["flake", "lift", HELD.toUpperCase()]);
    expect(lift.code).toBe(0);
    expect(lift.out).toContain(`Flake hold on ${HELD} lifted.`);
    expect((await runCli(dbPath, ["flake", "lift", HELD])).out).toContain(`${HELD} is not held for flake work.`);
    expect((await runCli(dbPath, ["flake", "holds"])).out).toContain("No machine is held for flake work.");
  });

  test("a hold needs a reason", async () => {
    seams();
    const dbPath = freshDbPath();
    const r = await runCli(dbPath, ["flake", "hold", HELD]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("--reason");
    expect(await withDb(dbPath, (db) => listFlakeHolds(db))).toHaveLength(0);
  });

  test("a host matches by machine name or alias, ignoring case and the domain", async () => {
    const db = freshDb();
    await hold(db);
    const holds = await listFlakeHolds(db);
    expect(flakeHoldFor(holds, "Held-Box.local")?.machine).toBe(HELD);
    expect(flakeHoldFor(holds, `${ALIAS}.tailnet.example`)?.machine).toBe(HELD);
    expect(flakeHoldFor(holds, "free-box")).toBeNull();
    expect(flakeHoldFor(holds, "")).toBeNull();
  });

  test("a hold or a lift by an alias acts on the machine's one hold", async () => {
    const db = freshDb();
    await hold(db);
    await setFlakeHold(db, { machine: `${ALIAS}.local`, aliases: [], reason: "A new rule", by: "owner@desk" });
    expect((await listFlakeHolds(db)).map((h) => h.reason)).toEqual(["A new rule"]);
    expect((await liftFlakeHold(db, HELD)).lifted).toBe(false);
    expect((await liftFlakeHold(db, ALIAS)).lifted).toBe(true);
    expect(await listFlakeHolds(db)).toHaveLength(0);
  });
});

describe("a flake dispatch on a held machine refuses", () => {
  test("names the rule and queues nothing; --no-flake-slot still refuses; after the lift it dispatches", async () => {
    seams(`${HELD}.local`);
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const id = await withDb(dbPath, (db) => ticket(db, PRIORITY_FLAKE));
    await withDb(dbPath, hold);

    const r = await dispatch(dbPath, repo, id);
    expect(r.code).toBe(1);
    expect(r.err).toContain(REFUSAL);
    expect(r.launches).toHaveLength(0);
    expect(await rowCount(dbPath)).toBe(0);

    const forced = await dispatch(dbPath, repo, id, "--no-flake-slot", "The owner said go");
    expect(forced.code).toBe(1);
    expect(forced.err).toContain(REFUSAL);
    expect(await rowCount(dbPath)).toBe(0);

    expect((await runCli(dbPath, ["flake", "lift", HELD])).code).toBe(0);
    const after = await dispatch(dbPath, repo, id);
    expect(after.code).toBe(0);
    expect(after.launches).toHaveLength(1);
  });

  test("a non-flake ticket on the held machine dispatches", async () => {
    seams(HELD);
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const id = await withDb(dbPath, (db) => ticket(db, PRIORITY_MEDIUM));
    await withDb(dbPath, hold);
    const r = await dispatch(dbPath, repo, id);
    expect(r.code).toBe(0);
    expect(r.launches).toHaveLength(1);
  });

  test("a flake dispatch on another machine launches, and its prompt names the hold and its aliases", async () => {
    seams("free-box");
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const id = await withDb(dbPath, (db) => ticket(db, PRIORITY_FLAKE));
    await withDb(dbPath, hold);
    const r = await dispatch(dbPath, repo, id);
    expect(r.code).toBe(0);
    expect(r.launches).toHaveLength(1);
    expect(JSON.stringify(r.launches[0])).toContain(SENTENCE);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The store paths: enqueue over the API, the claim, the retakes and the lease.

function storeFixture(host = "free-box"): { db: Db; repo: string } {
  seams(host);
  const db = freshDb();
  const repo = join(mkdtempSync(join(tmpdir(), "ob-flake-hold-store-")), "acme");
  mkdirSync(join(repo, ".git"), { recursive: true });
  cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
  return { db, repo };
}

async function queue(db: Db, repo: string, ref: string): Promise<SpinoffRow> {
  const branch = `ob-${ref}`;
  const worktree = `${repo}.${branch}`;
  mkdirSync(worktree, { recursive: true });
  cleanup.push(() => rmSync(worktree, { recursive: true, force: true }));
  return (await enqueueSpinoff(db, { ticketRef: ref, repo, branch, worktree, mode: "interactive", brief: "do it", launcher: "t3" })).row;
}

/** A flake row claimed on a free machine and handed off, so a send-back or a resume takes the slot again. */
async function handedOff(db: Db, repo: string): Promise<SpinoffRow> {
  const row = await queue(db, repo, await ticket(db, PRIORITY_FLAKE));
  const out = await claimSpinoffRow(db, row.id, "", { host: "free-box" });
  expect(out.error).toBeNull();
  await registerAgent(db, { id: row.branch, ticket: row.ticket_ref, branch: row.branch, worktree: row.worktree, status: "working", ttlS: 900 });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = ? WHERE id = ?").run(row.branch, row.id);
  return (await markSpinoffReady(db, { ...out.claimed!, status: "launched", agent_id: row.branch })).row;
}

describe("the API's enqueue checks the host the client sent", () => {
  test("a held host refuses and leaves no row, --no-flake-slot too; the server's own host does not count", async () => {
    const { db, repo } = storeFixture(HELD);
    const store = asStore(db);
    await hold(db);
    const flake = await ticket(db, PRIORITY_FLAKE);
    const req = { ticket_ref: flake, repo, branch: `ob-${flake}`, mode: "interactive" as const, brief: "b", no_check: "test" };

    await expect(apiEnqueue(store, { ...req, host: `${HELD}.local` })).rejects.toThrow(REFUSAL);
    await expect(apiEnqueue(store, { ...req, host: ALIAS, no_flake_slot: "his call" })).rejects.toThrow(REFUSAL);
    expect(await listSpinoffs(db)).toHaveLength(0);

    // this process runs as the held machine, but the client says it launches on another: the row queues
    const out = await apiEnqueue(store, { ...req, host: "free-box" });
    expect(out.row.brief).toContain(SENTENCE);
  });

  test("a non-flake ticket from a held host queues", async () => {
    const { db, repo } = storeFixture();
    await hold(db);
    const plain = await ticket(db, PRIORITY_MEDIUM);
    const out = await apiEnqueue(asStore(db), { ticket_ref: plain, repo, branch: `ob-${plain}`, mode: "interactive", brief: "b", no_check: "test", host: HELD });
    expect(out.flake).toBe(false);
    expect(out.row.brief).not.toContain("Flake work is held");
  });

  test("after the lift the held host queues", async () => {
    const { db, repo } = storeFixture();
    await hold(db);
    await liftFlakeHold(db, HELD);
    const flake = await ticket(db, PRIORITY_FLAKE);
    const out = await apiEnqueue(asStore(db), { ticket_ref: flake, repo, branch: `ob-${flake}`, mode: "interactive", brief: "b", no_check: "test", host: HELD });
    expect(out.row.brief).not.toContain("Flake work is held");
  });
});

describe("the claim and the retakes check the launching machine", () => {
  test("a claim on a held machine leaves the row queued and takes no slot; after the lift it claims", async () => {
    const { db, repo } = storeFixture(HELD);
    await hold(db);
    const row = await queue(db, repo, await ticket(db, PRIORITY_FLAKE));

    const out = await claimSpinoffRow(db, row.id);
    expect(out.claimed).toBeNull();
    expect(out.error).toBe(REFUSAL);
    expect(await liveHold(db, FLAKE_SLOT_KEY)).toBeNull();
    expect((await listSpinoffs(db)).find((r) => r.id === row.id)?.status).toBe("pending");
    expect((await claimSpinoffRow(db, row.id, "", { host: `${ALIAS}.local` })).error).toBe(REFUSAL);

    await liftFlakeHold(db, HELD);
    expect((await claimSpinoffRow(db, row.id)).error).toBeNull();
    expect((await liveHold(db, FLAKE_SLOT_KEY))?.holder).toBe(row.branch);
  });

  test("a non-flake claim on a held machine goes through", async () => {
    const { db, repo } = storeFixture(HELD);
    await hold(db);
    const row = await queue(db, repo, await ticket(db, PRIORITY_MEDIUM));
    expect((await claimSpinoffRow(db, row.id)).error).toBeNull();
  });

  test("ob spinoff claim checks the --host it is given, and the split claim sends this machine's host", async () => {
    seams("free-box");
    const dbPath = freshDbPath();
    const id = await withDb(dbPath, async (db) => {
      await hold(db);
      const repo = join(mkdtempSync(join(tmpdir(), "ob-flake-hold-claim-")), "acme");
      mkdirSync(join(repo, ".git"), { recursive: true });
      cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
      return (await queue(db, repo, await ticket(db, PRIORITY_FLAKE))).id;
    });
    const r = await runCli(dbPath, ["spinoff", "claim", "--id", String(id), "--host", `${HELD}.local`]);
    expect(r.out).toContain(`#${id} left queued: ${REFUSAL}`);
    expect(await withDb(dbPath, (db) => liveHold(db, FLAKE_SLOT_KEY))).toBeNull();

    const calls: string[][] = [];
    const steps = remoteSpinoffSteps({ write: (argv: string[]) => (calls.push(argv), { ok: true, stdout: '{"claimed":null,"error":null}', message: "" }) } as never);
    await steps.claim({ id } as SpinoffRow);
    expect(calls[0]).toEqual(["spinoff", "claim", "--id", String(id), "--host", "free-box", "--claim-version", "1", "--json"]);
  });

  test("a --no-flake-slot row queued from a free machine is still refused when a held machine claims it", async () => {
    const { db, repo } = storeFixture();
    await hold(db);
    const flake = await ticket(db, PRIORITY_FLAKE);
    const queued = await apiEnqueue(asStore(db), { ticket_ref: flake, repo, branch: `ob-${flake}`, mode: "interactive", brief: "b", no_check: "test", host: "free-box", no_flake_slot: "his call" });
    const out = await claimSpinoffRow(db, queued.row.id, "", { host: HELD });
    expect(out.claimed).toBeNull();
    expect(out.error).toBe(REFUSAL);
    expect((await claimSpinoffRow(db, queued.row.id, "", { host: "free-box" })).error).toBeNull();
  });

  test("ob spinoff resume checks the --host it is given", async () => {
    seams("free-box");
    const dbPath = freshDbPath();
    const ref = await withDb(dbPath, async (db) => {
      const repo = join(mkdtempSync(join(tmpdir(), "ob-flake-hold-resume-")), "acme");
      mkdirSync(join(repo, ".git"), { recursive: true });
      cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
      const row = await handedOff(db, repo);
      await hold(db);
      return row.ticket_ref;
    });
    const r = await runCli(dbPath, ["spinoff", "resume", ref, "--note", "more", "--host", ALIAS]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(REFUSAL);
  });

  test("a spinoff argv sent whole over ssh carries this machine's host when its verb checks the hold", () => {
    seams("free-box");
    expect(withLaunchHost("spinoff", ["app-12"], ["spinoff", "app-12"])).toEqual(["spinoff", "app-12", "--host", "free-box"]);
    for (const sub of ["queue", "claim", "sendback", "resume", "reopen"]) {
      expect(withLaunchHost("spinoff", [sub, "app-12"], ["spinoff", sub, "app-12"])).toEqual(["spinoff", sub, "app-12", "--host", "free-box"]);
    }
    expect(withLaunchHost("spinoff", ["list"], ["spinoff", "list"])).toEqual(["spinoff", "list"]);
    expect(withLaunchHost("spinoff", ["queue", "app-12"], ["spinoff", "queue", "app-12", "--host", "x"])).toEqual(["spinoff", "queue", "app-12", "--host", "x"]);
    expect(withLaunchHost("spinoff", ["queue", "app-12"], ["spinoff", "queue", "app-12", "--host=x"])).toEqual(["spinoff", "queue", "app-12", "--host=x"]);
    expect(withLaunchHost("spinoff", ["app-12"], ["spinoff", "app-12", "--", "rest"])).toEqual(["spinoff", "app-12", "--host", "free-box", "--", "rest"]);
    expect(withLaunchHost("add", ["a title"], ["add", "a title"])).toEqual(["add", "a title"]);
  });

  test("a send-back and a resume on a held machine refuse and leave the row handed off; after the lift they go", async () => {
    const { db, repo } = storeFixture();
    const sent = await handedOff(db, repo);
    const resumed = await handedOff(db, repo);
    await hold(db);

    await expect(markSpinoffSentBack(db, sent, {}, undefined, HELD)).rejects.toThrow(REFUSAL);
    await expect(markSpinoffResumed(db, resumed, { note: "more" }, undefined, `${ALIAS}.local`)).rejects.toThrow(REFUSAL);
    const rows = await listSpinoffs(db);
    expect(rows.find((r) => r.id === sent.id)?.status).toBe("ready-for-gate");
    expect(rows.find((r) => r.id === resumed.id)?.status).toBe("ready-for-gate");
    expect(await liveHold(db, FLAKE_SLOT_KEY)).toBeNull();

    await liftFlakeHold(db, HELD);
    expect((await markSpinoffSentBack(db, sent, {}, undefined, HELD)).status).toBe("launched");
  });
});

describe("a flake:slot lease take by a holder on a held machine refuses", () => {
  test("through acquireLease and acquireLeases; another key or another host is not touched; after the lift it goes", async () => {
    const db = freshDb();
    await hold(db);
    await expect(acquireLease(db, FLAKE_SLOT_KEY, `1@${HELD}.local`, 60)).rejects.toThrow(REFUSAL);
    await expect(acquireLeases(db, ["ticket:app-12", FLAKE_SLOT_KEY], `flaky:2@${ALIAS}`, 60)).rejects.toThrow(REFUSAL);
    expect(await liveHold(db, FLAKE_SLOT_KEY)).toBeNull();
    expect(await liveHold(db, "ticket:app-12")).toBeNull();

    expect((await acquireLease(db, "cpu:browser", `1@${HELD}.local`, 60)).ok).toBe(true);
    expect((await acquireLease(db, FLAKE_SLOT_KEY, "ob-app-12", 60)).ok).toBe(true);

    await liftFlakeHold(db, HELD);
    expect((await acquireLeases(db, [FLAKE_SLOT_KEY], "ob-app-12", 60)).ok).toBe(true);
    expect((await acquireLease(db, "flake:slot", `3@${HELD}.local`, 60)).ok).toBe(false); // held by ob-app-12, not refused by the hold
  });

  test("ob lease acquire flake:slot names the rule", async () => {
    seams(HELD);
    const dbPath = freshDbPath();
    await withDb(dbPath, hold);
    const r = await runCli(dbPath, ["lease", "acquire", FLAKE_SLOT_KEY, "--holder", `1@${HELD}.local`]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(REFUSAL);
  });
});

describe("the launch prompt names every live hold", () => {
  test("a flake row's prompt carries the sentence, a non-flake row's does not, and the lift removes it", async () => {
    seams();
    const db = freshDb();
    await hold(db);
    const flake = await ticket(db, PRIORITY_FLAKE);
    const plain = await ticket(db, PRIORITY_MEDIUM);
    expect(await spinoffAskFor(db, null, flake)).toContain(SENTENCE);
    expect(await spinoffAskFor(db, null, plain)).not.toContain("Flake work is held");
    await liftFlakeHold(db, HELD);
    expect(await spinoffAskFor(db, null, flake)).not.toContain("Flake work is held");
  });
});

// ---------------------------------------------------------------------------------------------------------
// Over the API: every token reads the holds; only the admin token holds and lifts.

describe("flake holds over the API", () => {
  const BASE = "https://ob.example.test";
  const TOKEN = "flake-admin-token-that-is-long-enough";
  const ALICE = "alice-scoped-token-0123456789abcdef0123456789";

  function serve() {
    const dir = mkdtempSync(join(tmpdir(), "ob-flake-hold-api-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = sqliteStoreFor(openDb(join(dir, "ob.db"), { create: true }));
    const tokens = join(dir, "tokens.json");
    writeFileSync(tokens, JSON.stringify([{ user: "alice", sha256: sha256Hex(ALICE), projects: ["proj"], families: ["items"] }]));
    chmodSync(tokens, 0o600);
    const api = createObApi({
      store: async () => store,
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
      scopedTokens: () => loadScopedTokens(tokens),
    });
    const call = (token: string, method: string, path: string, body?: unknown) =>
      api(new Request(`http://api-host.local${OB_API_PREFIX}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
    const transport: ApiTransport = async (req) => {
      const res = await api(new Request(req.url.replace(BASE, "http://api-host.local"), { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
      return { status: res.status, body: await res.text() };
    };
    const run = (args: string[]) => runCli(freshDbPath(), args, { api: { base: BASE, token: TOKEN, transport } });
    return { store, call, run };
  }

  test("a scoped token reads the holds but cannot hold or lift", async () => {
    const { store, call } = serve();
    await hold(store);
    const read = await call(ALICE, "GET", "/flake/holds");
    expect(read.status).toBe(200);
    expect(((await read.json()) as { holds: Array<{ machine: string }> }).holds.map((h) => h.machine)).toEqual([HELD]);

    expect((await call(ALICE, "POST", "/flake/hold", { machine: "other-box", reason: RULE })).status).toBe(403);
    expect((await call(ALICE, "POST", "/flake/lift", { machine: HELD })).status).toBe(403);
    expect(await listFlakeHolds(store)).toHaveLength(1);

    expect((await call(TOKEN, "POST", "/flake/lift", { machine: HELD })).status).toBe(200);
    expect(await listFlakeHolds(store)).toHaveLength(0);
  });

  test("ob flake hold, holds and lift work through the API client", async () => {
    seams();
    const { store, run } = serve();
    const set = await run(["flake", "hold", HELD, "--reason", RULE, "--alias", ALIAS]);
    expect(set.code).toBe(0);
    expect(set.out).toContain(`Flake work is held on ${HELD} (also ${ALIAS}): ${RULE}`);
    expect((await listFlakeHolds(store))[0]).toMatchObject({ machine: HELD, aliases: [ALIAS], reason: RULE });
    expect((await run(["flake", "holds"])).out).toContain(`${HELD} (also ${ALIAS}): ${RULE}`);
    expect((await run(["flake", "lift", HELD])).out).toContain(`Flake hold on ${HELD} lifted.`);
    expect(await listFlakeHolds(store)).toHaveLength(0);
  });

  test("a claim through the API client on a held machine prints the refusal", async () => {
    seams(`${HELD}.local`);
    const { store, run } = serve();
    await hold(store);
    const repo = join(mkdtempSync(join(tmpdir(), "ob-flake-hold-api-claim-")), "acme");
    mkdirSync(join(repo, ".git"), { recursive: true });
    cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
    const row = await queue(store as never, repo, await ticket(store, PRIORITY_FLAKE));
    expect((await run(["spinoff", "claim", "--id", String(row.id)])).out).toContain(`#${row.id} left queued: ${REFUSAL}`);
  });
});
