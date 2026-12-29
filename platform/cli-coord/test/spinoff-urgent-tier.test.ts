import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { freshDb, runCli } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { createItem, editItem } from "../../../apps/cli/src/items.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import { spinoffLaunchable, spinoffStamp } from "../../../apps/cli/src/api/handlers.ts";
import { PRIORITY_CRITICAL, PRIORITY_FLAKE, PRIORITY_HIGH, PRIORITY_LOW, PRIORITY_MEDIUM, PRIORITY_URGENT } from "../../../apps/cli/src/priority.ts";
import { __setSh, claimSpinoffRow, drainSpinoffs, enqueueSpinoff, listSpinoffs, type SpinoffRow } from "../src/commands/spinoff.ts";

const SOL = "gpt-6.2-sol";
const ASTRA = "gpt-6.3-astra";
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function fixture(): { repo: string; t3: FakeT3Install } {
  const repo = join(mkdtempSync(join(tmpdir(), "ob-urgent-tier-")), "acme");
  mkdirSync(join(repo, ".git"), { recursive: true });
  cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
  const restoreSh = __setSh(() => ({ ok: true, err: "", out: "" }));
  cleanup.push(restoreSh);
  const t3 = installFakeT3([repo], undefined, {}, [{
    providerInstanceId: "codex", displayName: "Codex",
    models: [SOL, ASTRA].map((id) => ({ id, options: [{ id: "reasoningEffort", values: id === SOL ? ["low", "medium", "high"] : ["medium", "high"], default: "medium" }] })),
  }]);
  cleanup.push(t3.restore);
  return { repo, t3 };
}

async function ticket(db: ReturnType<typeof freshDb>, priority: number, title = "A ticket"): Promise<string> {
  const ref = await createItem(db, { type: "task", title });
  await editItem(db, ref, { priority });
  return ref;
}

async function queue(db: ReturnType<typeof freshDb>, repo: string, ref: string, tier?: "complex" | "medium" | "simple", complexity?: number) {
  const branch = `ob-${ref}`;
  const worktree = `${repo}.${branch}`;
  mkdirSync(worktree, { recursive: true });
  cleanup.push(() => rmSync(worktree, { recursive: true, force: true }));
  return enqueueSpinoff(db, { ticketRef: ref, repo, branch, worktree, mode: "interactive", brief: "do it", launcher: "t3", ...(tier !== undefined ? { tier } : {}), ...(complexity !== undefined ? { complexity } : {}) });
}

function inMemoryApi(db: ReturnType<typeof freshDb>) {
  const token = "a-test-bearer-token-that-is-long-enough";
  const handler = createObApi({
    store: async () => asStore(db),
    token: () => ({ token, path: "/unused", reason: null, message: null }),
  });
  const transport: ApiTransport = async ({ url, method, headers, body }) => {
    const res = await handler(new Request(url, { method, headers, ...(body ? { body } : {}) }));
    return { status: res.status, body: await res.text() };
  };
  return { api: { base: "https://ob.example.test", token, transport } };
}

async function routedFixture(path: string, efforts = ["medium", "medium", "medium"]) {
  const { repo, t3 } = fixture();
  const dbPath = join(repo, "test.sqlite");
  const db = openDb(dbPath);
  cleanup.push(() => db.close());
  await setConfig(db, "repo_checkouts", JSON.stringify({ acme: repo }));
  const deps = path === "api" ? inMemoryApi(db) : {};
  const saved = process.env.OB_MODELS_FILE;
  cleanup.push(() => { if (saved === undefined) delete process.env.OB_MODELS_FILE; else process.env.OB_MODELS_FILE = saved; });
  process.env.OB_MODELS_FILE = join(repo, "models.jsonc");
  writeFileSync(process.env.OB_MODELS_FILE, JSON.stringify({ active: "p", profiles: { p: { routes: {
    "builder.1-3": { chain: ["codex:" + SOL], effort: efforts[0] },
    "builder.4-6": { chain: ["codex:" + SOL], effort: efforts[1] },
    "builder.7-10": { chain: ["codex:" + ASTRA], effort: efforts[2] },
  } } } }));
  return { db, dbPath, deps, t3, repo };
}

for (const path of ["local", "api"]) {
  test(`${path} validates explicit effort against the urgent ticket's own range`, async () => {
    const { db, dbPath, deps, t3, repo } = await routedFixture(path);
    const ref = await ticket(db, PRIORITY_URGENT);
    const worktree = repo + ".work";
    mkdirSync(worktree);
    const args = ["spinoff", "--no-check", "test", ref, "--repo", repo, "--branch", "work", "--worktree", worktree, "--brief", "do it", "--effort", "low"];
    const launch = await runCli(dbPath, args, deps);
    expect(launch.code, launch.err).toBe(0);
    expect(launch.out).toContain("complexity 5/10 (medium, default)");
    expect(t3.launches[0]?.modelSelection).toEqual({ instanceId: "codex", model: SOL, options: { reasoningEffort: "low" } });
    expect((await listSpinoffs(db))[0]).toMatchObject({ complexity: 5, effort: "low" });
  });

  test(`${path} promotion before launch preserves the configured effort for each range`, async () => {
    const { db, dbPath, deps, t3, repo } = await routedFixture(path, ["low", "medium", "high"]);
    for (const [score, model, effort] of [[3, SOL, "low"], [5, SOL, "medium"], [7, ASTRA, "high"]] as const) {
      const ref = await ticket(db, PRIORITY_MEDIUM, "Score " + score);
      const worktree = repo + "." + score;
      mkdirSync(worktree);
      const args = ["--no-check", "test", ref, "--repo", repo, "--branch", "work-" + score, "--worktree", worktree, "--brief", "do it"];
      const queued = await runCli(dbPath, ["spinoff", "queue", ...args, "--complexity", String(score)], deps);
      expect(queued.code, queued.err).toBe(0);
      await editItem(db, ref, { priority: PRIORITY_URGENT });
      const launch = await runCli(dbPath, ["spinoff", ...args], deps);
      expect(launch.code, launch.err).toBe(0);
      expect(launch.out).toContain(`complexity ${score}/10`);
      expect(launch.out + launch.err).not.toContain("raised");
      expect(t3.launches.at(-1)?.modelSelection).toEqual({ instanceId: "codex", model, options: { reasoningEffort: effort } });
      expect((await listSpinoffs(db)).find((r) => r.item_id === ref)).toMatchObject({ complexity: score, effort: `route (${effort})` });
    }
  });

  for (const priority of [PRIORITY_MEDIUM, PRIORITY_URGENT, PRIORITY_CRITICAL]) {
    test.each([1, 3, 4, 5, 6, 7, 10, undefined])(`${path} priority ${priority} routes score %p`, async (score) => {
      const { db, dbPath, deps, t3, repo } = await routedFixture(path);
      const complexity = score ?? 5;
      const tier = complexity <= 3 ? "simple" : complexity <= 6 ? "medium" : "complex";
      const model = complexity <= 6 ? SOL : ASTRA;
      const ref = await ticket(db, priority);
      const worktree = repo + ".work";
      mkdirSync(worktree);
      const args = ["--no-check", "a test fixture", ref, "--branch", "work", "--repo", repo, "--worktree", worktree, "--launcher", "t3", "--brief", "do it", ...(score ? ["--complexity", String(score)] : [])];
      const run = (...sub: string[]) => runCli(dbPath, ["spinoff", ...sub, ...args], deps);
      const queued = await run("queue", "--json");
      expect(queued.err).not.toContain("raised");
      expect(queued.code, queued.err).toBe(0);
      expect(JSON.parse(queued.out)).toMatchObject({ complexity, tier, urgent: priority !== PRIORITY_MEDIUM, raised_from: null, row: { complexity, tier } });
      const text = await run("queue");
      expect(text.out).toContain(`complexity ${complexity}/10 (${tier})`);
      expect(text.out + text.err).not.toContain("raised");
      const launched = await run("--json");
      expect(launched.err).not.toContain("raised");
      expect(JSON.parse(launched.out)).toMatchObject({ status: "launched", complexity, tier, effort: "route (medium)" });
      expect(t3.launches.map((l) => l.modelSelection)).toEqual([{ instanceId: "codex", model, options: { reasoningEffort: "medium" } }]);
      expect((await listSpinoffs(db))[0]).toMatchObject({ complexity, tier, effort: "route (medium)" });
    });
  }
}

describe("priority changes keep the recorded rating", () => {
  test("urgent work and a low-priority blocker of critical work precede ordinary work", async () => {
    const { db, dbPath } = await routedFixture("local");
    await ticket(db, PRIORITY_MEDIUM, "Ordinary");
    await ticket(db, PRIORITY_URGENT, "Urgent");
    const blocker = await ticket(db, PRIORITY_LOW, "Blocker");
    const blocked = await ticket(db, PRIORITY_CRITICAL, "Blocked");
    expect((await runCli(dbPath, ["link", blocker, "blocks", blocked])).code).toBe(0);
    const next = await runCli(dbPath, ["next", "--json"]);
    const titles = JSON.parse(next.out).map((item: { title: string }) => item.title);
    expect(titles.filter((t: string) => t !== "Blocked")).toEqual(["Blocker", "Urgent", "Ordinary"]);
  });

  test("promotion before dedup leaves the score until an explicit pending rerating", async () => {
    const db = freshDb();
    const { repo } = fixture();
    const ref = await ticket(db, PRIORITY_MEDIUM);
    await queue(db, repo, ref, "simple");
    await editItem(db, ref, { priority: PRIORITY_URGENT });
    expect(await queue(db, repo, ref)).toMatchObject({ deduped: true, urgent: true, raisedFrom: null, row: { complexity: 2, tier: "simple" } });
    expect((await queue(db, repo, ref, "medium")).row).toMatchObject({ complexity: 5, tier: "medium" });
  });

  test("promotion after enqueue keeps the delayed launch and stamp on the recorded route", async () => {
    const db = freshDb();
    const { repo, t3 } = fixture();
    const ref = await ticket(db, PRIORITY_MEDIUM);
    await queue(db, repo, ref, "medium");
    await editItem(db, ref, { priority: PRIORITY_CRITICAL });
    expect((await drainSpinoffs(db)).failed).toEqual([]);
    expect(t3.launches[0]!.modelSelection.model).toBe(SONNET);
    expect((await listSpinoffs(db))[0]).toMatchObject({ complexity: 5, tier: "medium", model: SONNET });
  });

  test.each([
    ["flake", PRIORITY_FLAKE],
    ["high", PRIORITY_HIGH],
    ["low", PRIORITY_LOW],
  ])("a %s ticket keeps the tier it was given", async (_name, priority) => {
    const db = freshDb();
    const { repo, t3 } = fixture();
    const ref = await ticket(db, priority);
    const { row, urgent, raisedFrom } = await queue(db, repo, ref, "medium");
    expect(row.tier).toBe("medium");
    expect(urgent).toBe(false);
    expect(raisedFrom).toBeNull();
    const drained = await drainSpinoffs(db);
    expect(drained.failed).toEqual([]);
    expect(t3.launches[0]!.modelSelection.model).toBe(SONNET);
    expect(((await listSpinoffs(db))[0] as SpinoffRow).tier).toBe("medium");
  });

  test("a trial leg and a ref with no item keep the tier they were given", async () => {
    const db = freshDb();
    const { repo } = fixture();
    const ref = await ticket(db, PRIORITY_URGENT);
    const leg = await enqueueSpinoff(db, { ticketRef: ref, repo, branch: `${ref.toLowerCase()}-b`, mode: "interactive", brief: "b", launcher: "t3", tier: "medium", trialLeg: "b", trialModel: "opencode:x" });
    expect(leg.row.tier).toBe("medium");
    expect(leg.raisedFrom).toBeNull();

    const noItem = await enqueueSpinoff(db, { ticketRef: "zz-no-such", repo, branch: "zz-no-such", mode: "interactive", brief: "b", launcher: "t3", tier: "simple" });
    expect(noItem.row.tier).toBe("simple");
    expect(noItem.urgent).toBe(false);
  });
});

describe("an urgent row meets a thread that already exists (OB-2075)", () => {
  async function medium() {
    const db = freshDb();
    const { repo, t3 } = fixture();
    const ref = await ticket(db, PRIORITY_MEDIUM);
    const { row } = await queue(db, repo, ref, "medium");
    t3.threads.push({
      threadId: "t3-old", projectId: "proj-0", title: `${row.ticket_ref} · old`, status: "running", worktreePath: row.worktree, branch: row.branch,
      settled: false, archived: false, model: SONNET, providerInstanceId: "claudeAgent", activeRunId: "run-old", latestRunId: "run-old",
    });
    await editItem(db, ref, { priority: PRIORITY_URGENT });
    return { db, t3, row };
  }

  test("an unsettled Sonnet thread is adopted on its own model and the row keeps its tier", async () => {
    const { db, t3, row } = await medium();
    const err: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => (err.push(String(chunk)), true)) as typeof process.stderr.write;
    let res;
    try {
      res = await drainSpinoffs(db);
    } finally {
      process.stderr.write = write;
    }
    expect(err.join("")).not.toContain("raised");
    expect(res.failed).toEqual([]);
    expect(t3.launches).toHaveLength(0);
    const after = (await listSpinoffs(db)).find((r) => r.id === row.id) as SpinoffRow;
    expect(after.status).toBe("launched");
    expect(after.t3_thread_id).toBe("t3-old");
    expect(after.model).toBe(SONNET);
    expect(after.tier).toBe("medium");
  });

  test.each([5, 7])("legacy raised stamps preserve recorded score %i", async (complexity) => {
    const db = freshDb();
    const { repo } = fixture();
    const ref = await ticket(db, PRIORITY_MEDIUM);
    const { row } = await queue(db, repo, ref, undefined, complexity);
    await editItem(db, ref, { priority: PRIORITY_URGENT });
    const store = asStore(db);
    expect((await spinoffLaunchable(store, {})).rows[0]).toMatchObject({ urgent: true, raised_from: null, row: { complexity, tier: row.tier } });
    await claimSpinoffRow(db, row.id);
    await spinoffStamp(store, { id: row.id, outcome: "launched", model: OPUS, raised: true });
    expect((await listSpinoffs(db))[0]).toMatchObject({ complexity, tier: row.tier });
  });

  test("an urgent rerating cannot replace a running thread on another model", async () => {
    const { db, t3, row } = await medium();
    await queue(db, row.repo, row.ticket_ref, "complex");
    expect((await drainSpinoffs(db)).failed[0]?.error).toContain("settle that thread");
    expect(t3.launches).toHaveLength(0);
    expect(t3.threads[0]).toMatchObject({ model: SONNET, activeRunId: "run-old" });
    expect(t3.interrupts).toEqual([]);
  });
});
