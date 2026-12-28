// The pace line: while weekly usage runs more than 10 points ahead of the weekday share of the week gone, a
// dispatch of a ticket below high is refused, and `--no-pace '<why>'` lets one through onto the Decisions trail.
// A send-back is never pace-gated. In-process against fresh SQLite databases, a fake T3, a faked shell, a stubbed
// API transport and a usage-cache fixture (`OB_USAGE_T3_CACHE`): no network, no live store, no live cache.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProject, fakeRepoDir, freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { liveRead } from "../../../apps/cli/test/role-run-fixture.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { run } from "../../../apps/cli/src/cli.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import { createItem, editItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import {
  PRIORITY_CRITICAL,
  PRIORITY_FLAKE,
  PRIORITY_HIGH,
  PRIORITY_LOW,
  PRIORITY_MEDIUM,
  PRIORITY_NONE,
  PRIORITY_URGENT,
} from "../../../apps/cli/src/priority.ts";
import { enqueue as apiEnqueue } from "../../../apps/cli/src/api/handlers.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { __setT3Seam, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { resetUsageUnknownWarning } from "../../../apps/cli/src/usage-gate.ts";
import { __setSh, enqueueSpinoff, listSpinoffs } from "../src/commands/spinoff.ts";

const cleanup: Array<() => void> = [];
let savedCache: string | undefined;
let savedThread: string | undefined;
beforeEach(() => {
  savedCache = process.env.OB_USAGE_T3_CACHE;
  savedThread = process.env.T3CODE_THREAD_ID;
  delete process.env.T3CODE_THREAD_ID;
  resetUsageUnknownWarning();
});
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  if (savedCache === undefined) delete process.env.OB_USAGE_T3_CACHE;
  else process.env.OB_USAGE_T3_CACHE = savedCache;
  if (savedThread === undefined) delete process.env.T3CODE_THREAD_ID;
  else process.env.T3CODE_THREAD_ID = savedThread;
});

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

/**
 * A cache at `usedPercent`, checked a minute ago. `ahead` puts the reset a week out less a minute, so almost none
 * of the week is gone whatever day the suite runs; otherwise the reset is a minute away, so the whole week is gone.
 */
function usage(usedPercent: number, ahead: boolean): void {
  const dir = mkdtempSync(join(tmpdir(), "ob-pace-cache-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "claudeAgent.json");
  const now = Date.now();
  const resetsAt = new Date(now + (ahead ? WEEK - MINUTE : MINUTE)).toISOString();
  writeFileSync(
    file,
    JSON.stringify({ usageLimits: { checkedAt: new Date(now - MINUTE).toISOString(), windows: [{ id: "seven_day", usedPercent, resetsAt, windowDurationMins: 10080 }] } }),
  );
  process.env.OB_USAGE_T3_CACHE = file;
}

async function ticket(dbPath: string, priority: number): Promise<string> {
  const db = openDb(dbPath, { create: true });
  try {
    const id = await createItem(db, { type: "task", title: "A ticket", body: "## Drilled\n- read\n\n## Done when\n- a test" });
    await editItem(db, id, { priority });
    return id;
  } finally {
    db.close();
  }
}

/** A ticket with no priority of its own in the focus project, so `ob show` prints it as a derived high. */
async function derivedHigh(dbPath: string): Promise<string> {
  expect((await addProject((a) => runCli(dbPath, a), "acme", "--kind", "side")).code).toBe(0);
  const added = await runCli(dbPath, ["add", "A focus ticket", "--project", "acme", "-q"]);
  expect(added.code).toBe(0);
  const id = added.out.trim();
  const db = openDb(dbPath);
  try {
    const projectId = (db.query("SELECT project_id FROM item WHERE id = ?").get(id) as { project_id: string }).project_id;
    await setConfig(db, "focus_project", projectId);
  } finally {
    db.close();
  }
  return id;
}

async function dispatch(dbPath: string, args: string[]) {
  cleanup.push(__setSh(() => ({ ok: true, err: "", out: "" })));
  const repo = fakeRepoDir();
  const t3 = installFakeT3([repo]);
  cleanup.push(t3.restore);
  const wt = mkdtempSync(join(tmpdir(), "ob-pace-wt-"));
  cleanup.push(() => rmSync(wt, { recursive: true, force: true }));
  const [first, ...rest] = args;
  const lead = first === "queue" ? ["spinoff", "queue", rest.shift()!] : ["spinoff", first!];
  return runCli(dbPath, [...lead, "--repo", repo, "--branch", `build-${Date.now()}`, "--worktree", wt, "--brief", "b", "--no-check", "test", ...rest]);
}

const rows = async (dbPath: string) => JSON.parse((await runCli(dbPath, ["spinoff", "list", "--json"])).out) as unknown[];

async function noPaceTrail(dbPath: string, id: string) {
  const db = openDb(dbPath);
  try {
    return (await decisionsForItem(asStore(db), id)).filter((d) => d.from === "pace" && d.to === "no-pace");
  } finally {
    db.close();
  }
}

describe("the dispatch pace line, local path", () => {
  test.each([["spinoff <ref>", false], ["spinoff queue <ref>", true]] as const)(
    "%s refuses a medium ticket while ahead, names the percentages and leaves no row",
    async (_label, queue) => {
      usage(50, true);
      const dbPath = freshDbPath();
      const id = await ticket(dbPath, PRIORITY_MEDIUM);
      const r = await dispatch(dbPath, queue ? ["queue", id] : [id]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/not dispatched: weekly Claude usage is 50%, \d+% of the week gone \(\d+ points ahead, resets (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d\)/);
      expect(r.err).toContain(`${id} is medium; only critical, urgent, flake and high dispatch while ahead. Nothing was queued. Override with --no-pace '<why>'.`);
      expect(await rows(dbPath)).toEqual([]);
    },
  );

  test.each([["low", PRIORITY_LOW], ["none", PRIORITY_NONE]] as const)("a %s ticket is refused while ahead", async (_label, priority) => {
    usage(50, true);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, priority);
    expect((await dispatch(dbPath, ["queue", id])).code).toBe(1);
    expect(await rows(dbPath)).toEqual([]);
  });

  test.each([
    ["high", PRIORITY_HIGH],
    ["urgent", PRIORITY_URGENT],
    ["flake", PRIORITY_FLAKE],
    ["critical", PRIORITY_CRITICAL],
  ] as const)("a %s ticket is dispatched while ahead", async (_label, priority) => {
    usage(50, true);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, priority);
    expect((await dispatch(dbPath, ["queue", id])).code).toBe(0);
    expect(await rows(dbPath)).toHaveLength(1);
  });

  test("a derived high (no priority of its own, in the focus project) is dispatched while ahead", async () => {
    usage(50, true);
    const dbPath = freshDbPath();
    const id = await derivedHigh(dbPath);
    const r = await dispatch(dbPath, ["queue", id]);
    expect(r.code).toBe(0);
    expect(await rows(dbPath)).toHaveLength(1);
  });

  test("a medium ticket is dispatched when usage is not ahead", async () => {
    usage(50, false);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_MEDIUM);
    expect((await dispatch(dbPath, ["queue", id])).code).toBe(0);
  });

  test("--no-pace '<why>' passes a medium ticket, from a T3 thread too, and lands on the Decisions trail", async () => {
    usage(50, true);
    process.env.T3CODE_THREAD_ID = "thread-1";
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_MEDIUM);
    const r = await dispatch(dbPath, ["queue", id, "--no-pace", "x"]);
    expect(r.code).toBe(0);
    expect(await rows(dbPath)).toHaveLength(1);
    const trail = await noPaceTrail(dbPath, id);
    expect(trail).toHaveLength(1);
    expect(trail[0]!.note).toBe("x");
  });

  test("--no-pace is recorded even when it was not needed", async () => {
    usage(50, false);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_HIGH);
    expect((await dispatch(dbPath, ["queue", id, "--no-pace", "x"])).code).toBe(0);
    expect(await noPaceTrail(dbPath, id)).toHaveLength(1);
  });

  test("an empty --no-pace reason exits 2 and leaves no row", async () => {
    usage(50, true);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_MEDIUM);
    const r = await dispatch(dbPath, ["queue", id, "--no-pace", "  "]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--no-pace needs a reason");
    expect(await rows(dbPath)).toEqual([]);
  });

  test("unknown usage warns once and dispatches", async () => {
    process.env.OB_USAGE_T3_CACHE = join(tmpdir(), "ob-pace-no-such-cache.json");
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_MEDIUM);
    const r = await dispatch(dbPath, ["queue", id]);
    expect(r.code).toBe(0);
    expect(r.err.match(/usage unknown \(.*\): the 98% and 10-point lines are not applied/g)).toHaveLength(1);
  });

  test("at 98% a high ticket is still refused, and --no-pace does not get past it", async () => {
    usage(99, true);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_HIGH);
    for (const extra of [[], ["--no-pace", "x"]]) {
      const r = await dispatch(dbPath, ["queue", id, ...extra]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("critical only.");
    }
    expect(await rows(dbPath)).toEqual([]);
  });

  test("over the API the server records no_pace on the trail and does not check", async () => {
    usage(50, true);
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, PRIORITY_MEDIUM);
    const db = openDb(dbPath);
    try {
      const res = await apiEnqueue(asStore(db), { ticket_ref: id, repo: fakeRepoDir(), branch: "b-api", mode: "interactive", brief: "b", no_check: "test", no_pace: "his call" });
      expect(res.row.id).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    expect((await noPaceTrail(dbPath, id))[0]!.note).toBe("his call");
  });
});

/** A T3 seam that only takes the send-back's note. */
function sendSeam(): { sends: unknown[] } {
  const sends: unknown[] = [];
  const no = () => async () => {
    throw new Error("not used here");
  };
  const seam = {
    interrupt: async () => {},
    projects: no(),
    capabilities: no(),
    list: no(),
    read: liveRead,
    launch: no(),
    rename: no(),
    settle: async () => {},
    send: async (input: unknown) => {
      sends.push(input);
    },
    wait: async () => ({ runId: null, status: "idle", timedOut: false }),
    queue: async () => ({ items: [], complete: true }),
    pin: async () => {},
    unpin: async () => {},
    disableAutoSettle: async () => {},
    queueCancel: async () => {},
  } as unknown as T3Seam;
  cleanup.push(__setT3Seam(seam));
  return { sends };
}

async function handedOff(priority: number): Promise<{ dbPath: string; id: string }> {
  const dbPath = freshDbPath();
  const id = await ticket(dbPath, priority);
  const db = openDb(dbPath);
  try {
    const wt = mkdtempSync(join(tmpdir(), "ob-pace-sb-"));
    cleanup.push(() => rmSync(wt, { recursive: true, force: true }));
    mkdirSync(wt, { recursive: true });
    const { row } = await enqueueSpinoff(db, { ticketRef: id, repo: "/r/omnislash", branch: `b-${id}`, worktree: wt, mode: "interactive", brief: "b" });
    db.query("UPDATE spinoff SET status = 'ready-for-gate', worktree = ?, launcher = 't3', t3_thread_id = 'builder-1', base_sha = 'base123' WHERE id = ?").run(wt, row.id);
  } finally {
    db.close();
  }
  cleanup.push(__setSh(() => ({ ok: true, err: "", out: "" })));
  return { dbPath, id };
}

async function statusOf(dbPath: string): Promise<string> {
  const db = openDb(dbPath);
  try {
    return (await listSpinoffs(db))[0]!.status;
  } finally {
    db.close();
  }
}

describe("a send-back and the pace line", () => {
  test("a medium row is sent back while ahead", async () => {
    usage(50, true);
    const { dbPath, id } = await handedOff(PRIORITY_MEDIUM);
    const t3 = sendSeam();
    const r = await runCli(dbPath, ["spinoff", "sendback", id, "--note", "fix it"]);
    expect(r.code).toBe(0);
    expect(t3.sends).toHaveLength(1);
  });

  test("--no-pace on a send-back exits 2 and sends nothing", async () => {
    usage(50, true);
    const { dbPath, id } = await handedOff(PRIORITY_MEDIUM);
    const t3 = sendSeam();
    const r = await runCli(dbPath, ["spinoff", "sendback", id, "--note", "fix it", "--no-pace", "x"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--no-pace does not apply to a send-back");
    expect(t3.sends).toEqual([]);
    expect(await statusOf(dbPath)).toBe("ready-for-gate");
  });
});

describe("the legacy ssh remote_host client and the pace line", () => {
  function recordingExec() {
    const calls: string[][] = [];
    const ok = { code: 0, connectionFailed: false };
    return {
      calls,
      stream: (_h: string, argv: string[]) => (calls.push(argv), ok),
      capture: (_h: string, argv: string[]) => (calls.push(argv), { ...ok, stdout: "", stderr: "" }),
      fetch: (_h: string, argv: string[]) => (calls.push(argv), { ...ok, stderr: "", bytes: new Uint8Array() }),
    };
  }

  async function dispatched(dbPath: string, argv: string[]) {
    const exec = recordingExec();
    const prevDb = process.env.OMNISLASH_DB;
    const origErr = process.stderr.write.bind(process.stderr);
    let err = "";
    (process.stderr.write as unknown) = (chunk: string) => ((err += chunk), true);
    process.env.OMNISLASH_DB = dbPath;
    try {
      // The good-night lock read a guarded command makes first is not the dispatch.
      return { code: await run(argv, { exec }), err, calls: exec.calls.filter((c) => c[0] !== "night") };
    } finally {
      (process.stderr.write as unknown) = origErr;
      if (prevDb === undefined) delete process.env.OMNISLASH_DB;
      else process.env.OMNISLASH_DB = prevDb;
    }
  }

  async function client(priority: number): Promise<{ dbPath: string; id: string }> {
    const dbPath = freshDbPath();
    const id = await ticket(dbPath, priority);
    const db = openDb(dbPath);
    await setConfig(db, "remote_host", "ob@10.0.0.20");
    db.close();
    return { dbPath, id };
  }

  test("a medium ticket is refused here while ahead, before the ssh hop; --no-pace and a send-back cross it", async () => {
    usage(50, true);
    const { dbPath, id } = await client(PRIORITY_MEDIUM);
    const refused = await dispatched(dbPath, ["spinoff", "queue", id]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("points ahead");
    expect(refused.calls).toEqual([]);

    const passed = await dispatched(dbPath, ["spinoff", "queue", id, "--repo", "omnislash", "--no-pace", "x"]);
    expect(passed.code).toBe(0);
    expect(passed.calls).toHaveLength(1);
    expect(passed.calls[0]).toContain("--no-pace");

    const sentBack = await dispatched(dbPath, ["spinoff", "sendback", id, "--note", "fix it"]);
    expect(sentBack.code).toBe(0);
    expect(sentBack.calls).toHaveLength(1);
  });
});

describe("the API client and the pace line", () => {
  const BASE = "https://ob.example.test";

  /** A transport answering the config, one item read and the enqueue, recording every request. */
  function apiStub(effective: string, priority: string | null) {
    const calls: ApiRequest[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const repo = mkdtempSync(join(tmpdir(), "ob-pace-api-repo-"));
    cleanup.push(() => rmSync(repo, { recursive: true, force: true }));
    mkdirSync(join(repo, ".git"));
    const answers: Record<string, (b: Record<string, unknown>) => unknown> = {
      "GET /spinoffs/config": () => ({ config: { repo_checkouts: { omnislash: repo }, launcher: "t3", launcher_by_repo: {}, engine: "claude" } }),
      "GET /items/42": () => ({ item: { id: "42", type: "task", title: "A ticket", body: "b", status: "todo", priority, effective_priority: effective, tags: [] } }),
      "POST /spinoffs": (b) => ({ row: { id: 9, ticket_ref: String(b.ticket_ref), status: "pending" }, deduped: false }),
    };
    const transport: ApiTransport = async (req) => {
      calls.push(req);
      const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
      bodies.push(body);
      const key = `${req.method} ${req.url.slice((BASE + OB_API_PREFIX).length).split("?")[0]}`;
      const answer = answers[key];
      if (!answer) return { status: 404, body: JSON.stringify({ error: { code: "unknown_endpoint", message: `no stub for ${key}` } }) };
      return { status: 200, body: JSON.stringify(answer(body)) };
    };
    const posted = () => bodies.filter((_b, i) => calls[i]!.method === "POST");
    return { opts: { api: { base: BASE, token: "test-token", transport } }, posted };
  }

  test("a medium ticket is refused before the request while ahead; nothing is posted", async () => {
    usage(50, true);
    const s = apiStub("medium", "medium");
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash"], s.opts);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/weekly Claude usage is 50%, \d+% of the week gone/);
    expect(r.err).toContain("42 is medium");
    expect(s.posted()).toEqual([]);
  });

  test.each(["high", "urgent", "flake", "critical"])("a %s ticket is posted while ahead", async (p) => {
    usage(50, true);
    const s = apiStub(p, p);
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash"], s.opts);
    expect(r.code).toBe(0);
    expect(s.posted()).toHaveLength(1);
  });

  test("a derived high is posted while ahead", async () => {
    usage(50, true);
    const s = apiStub("high", null);
    expect((await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash"], s.opts)).code).toBe(0);
    expect(s.posted()).toHaveLength(1);
  });

  /** A transport answering the queue list with one handed-off row and the send-back flip, recording every POST. */
  function sendBackStub(repo: string) {
    const posts: string[] = [];
    const row = { id: 9, ticket_ref: "42", item_id: "42", status: "ready-for-gate", launcher: "t3", t3_thread_id: "t3-b", worktree: repo, branch: "b", repo };
    const transport: ApiTransport = async (req) => {
      const key = `${req.method} ${req.url.slice((BASE + OB_API_PREFIX).length).split("?")[0]}`;
      if (req.method === "POST") posts.push(key);
      if (key === "GET /spinoffs") return { status: 200, body: JSON.stringify({ spinoffs: [row] }) };
      if (key === "POST /spinoffs/sendback") return { status: 200, body: JSON.stringify({ row: { ...row, status: "launched" } }) };
      return { status: 404, body: JSON.stringify({ error: { code: "unknown_endpoint", message: `no stub for ${key}` } }) };
    };
    return { opts: { api: { base: BASE, token: "test-token", transport } }, posts };
  }

  test("a medium row is sent back over the API while ahead", async () => {
    usage(50, true);
    const repo = mkdtempSync(join(tmpdir(), "ob-pace-api-sb-"));
    cleanup.push(() => rmSync(repo, { recursive: true, force: true }));
    const t3 = sendSeam();
    const s = sendBackStub(repo);
    const r = await runCli(freshDbPath(), ["spinoff", "sendback", "42", "--note", "fix it"], s.opts);
    expect(r.code).toBe(0);
    expect(s.posts).toEqual(["POST /spinoffs/sendback"]);
    expect(t3.sends).toHaveLength(1);
  });

  test("--no-pace on a send-back over the API exits 2 and posts nothing", async () => {
    usage(50, true);
    const repo = mkdtempSync(join(tmpdir(), "ob-pace-api-sb-"));
    cleanup.push(() => rmSync(repo, { recursive: true, force: true }));
    const t3 = sendSeam();
    const s = sendBackStub(repo);
    const r = await runCli(freshDbPath(), ["spinoff", "sendback", "42", "--note", "fix it", "--no-pace", "x"], s.opts);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--no-pace does not apply to a send-back");
    expect(s.posts).toEqual([]);
    expect(t3.sends).toEqual([]);
  });

  test("--no-pace '<why>' posts a medium ticket and carries no_pace for the trail", async () => {
    usage(50, true);
    const s = apiStub("medium", "medium");
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash", "--no-pace", "x"], s.opts);
    expect(r.code).toBe(0);
    expect(s.posted()[0]!.no_pace).toBe("x");
  });

  test("an empty --no-pace exits 2 and posts nothing", async () => {
    usage(50, true);
    const s = apiStub("medium", "medium");
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash", "--no-pace", ""], s.opts);
    expect(r.code).toBe(2);
    expect(s.posted()).toEqual([]);
  });

  test("unknown usage warns and posts", async () => {
    process.env.OB_USAGE_T3_CACHE = join(tmpdir(), "ob-pace-no-such-cache.json");
    const s = apiStub("medium", "medium");
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash"], s.opts);
    expect(r.code).toBe(0);
    expect(r.err).toContain("the 98% and 10-point lines are not applied");
    expect(s.posted()).toHaveLength(1);
  });

  test("at 98% a high ticket is refused", async () => {
    usage(99, true);
    const s = apiStub("high", "high");
    const r = await runCli(freshDbPath(), ["spinoff", "queue", "42", "--repo", "omnislash"], s.opts);
    expect(r.code).toBe(1);
    expect(r.err).toContain("critical only.");
    expect(s.posted()).toEqual([]);
  });
});
