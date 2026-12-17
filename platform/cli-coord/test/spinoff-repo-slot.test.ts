// One regular builder per repo: the claim takes `repo:<project id>`, a dispatch into a held project is refused
// unless it says --parallel '<why>', and every path that ends a build frees the slot. In-process against fresh
// SQLite databases, a fake T3 and a faked shell: no network and no live store.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { fakeRepoDir, freshDb, freshDbPath, runCli, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { addTags, createItem } from "../../../apps/cli/src/items.ts";
import { decisionsForItem } from "../../../apps/cli/src/decisions.ts";
import { PRIORITY_FLAKE, PRIORITY_MEDIUM } from "../../../apps/cli/src/priority.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import { orm } from "../../../apps/cli/src/db/orm.ts";
import { spinoff } from "../../../apps/cli/src/db/schema.ts";
import { spinoffSendBack } from "../../../apps/cli/src/api/handlers.ts";
import type { Ctx } from "../../../apps/cli/src/ctx.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { registerAgent } from "../src/agent.ts";
import { finishAgent } from "../src/agent-register.ts";
import { liveHold } from "../src/lease.ts";
import { abandonSpinoff } from "../src/spinoff-abandon.ts";
import { recordParallel } from "../src/spinoff-repo-slot.ts";
import {
  __setSh,
  claimSpinoffRow,
  drainSpinoffs,
  enqueueSpinoff,
  getSpinoffRow,
  listSpinoffs,
  markSpinoffReady,
  markSpinoffResumed,
  markSpinoffSentBack,
  cmdSpinoff,
  reclaimSpinoffs,
  type SpinoffRow,
} from "../src/commands/spinoff.ts";
import { __setFlakeBoxPresent } from "../src/spinoff-flake.ts";
import { builderIdOf } from "../src/clean-repo.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function seams(): void {
  cleanup.push(__setSh(() => ({ ok: true, err: "", out: "" })));
  cleanup.push(__setFlakeBoxPresent(() => true));
}

type Db = Parameters<typeof createItem>[0];

/** A ticket in `project` (null: no project), at `priority`, with any tags. */
async function ticket(db: Db, project: string | null, opts: { priority?: number; tags?: string[] } = {}): Promise<string> {
  if (project) await registerTestProject(db, { name: project, kind: "side" });
  const id = await createItem(db, { type: "task", title: "A ticket", body: "## Drilled\n- read\n\n## Done when\n- a test", projectId: project });
  const s = asStore(db);
  await s.q.update(s.t.item).set({ priority: opts.priority ?? PRIORITY_MEDIUM }).where(eq(s.t.item.id, id));
  if (opts.tags) await addTags(db, id, opts.tags);
  return id;
}

// ---------------------------------------------------------------------------------------------------------
// Dispatch, through the real `ob spinoff <ref>` handler.

async function cliTicket(dbPath: string, project: string | null, opts: { priority?: number; tags?: string[] } = {}): Promise<string> {
  const db = openDb(dbPath);
  try {
    return await ticket(db, project, opts);
  } finally {
    db.close();
  }
}

async function dispatch(dbPath: string, repo: string, id: string, ...extra: string[]) {
  const t3 = installFakeT3([repo]);
  const wt = mkdtempSync(join(tmpdir(), "ob-repo-slot-"));
  try {
    const r = await runCli(dbPath, ["spinoff", id, "--repo", repo, "--branch", `build-${id}`, "--worktree", wt, "--brief", "b", "--no-check", "test", ...extra]);
    return { ...r, launches: t3.launches };
  } finally {
    t3.restore();
    rmSync(wt, { recursive: true, force: true });
  }
}

async function rows(dbPath: string): Promise<SpinoffRow[]> {
  return JSON.parse((await runCli(dbPath, ["spinoff", "list", "--json"])).out) as SpinoffRow[];
}

async function holderOf(dbPath: string, key: string): Promise<string | null> {
  const db = openDb(dbPath);
  try {
    return (await liveHold(db, key))?.holder ?? null;
  } finally {
    db.close();
  }
}

describe("a dispatch into a project another builder holds", () => {
  test("opt-in without a verified checkout stays exclusive through handoff, parallel dispatch and drain", async () => {
    seams();
    const path = freshDbPath();
    const repo = fakeRepoDir();
    const first = await cliTicket(path, "acme");
    const second = await cliTicket(path, "acme");
    const db = openDb(path);
    try {
      await setConfig(db, "scoped_admission_by_repo", '{"acme":true}');
      const launch = await dispatch(path, repo, first, "--parallel", "no verified checkout");
      expect(await liveHold(db, "repo:acme")).not.toBeNull();
      expect(launch.code).toBe(0);
      expect(launch.launches).toHaveLength(1);
      const [row] = await listSpinoffs(db, "launched");
      await markSpinoffReady(db, row!);
      expect(await liveHold(db, "repo:acme")).toBeNull();
      const refused = await dispatch(path, repo, second, "--parallel", "explicit override");
      expect(refused.launches).toHaveLength(0);
      expect(refused.err).toContain("protected by row");
      const drain = await drainSpinoffs(db);
      expect(drain.launched).toHaveLength(0);
      expect(await listSpinoffs(db, "pending")).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  test("exits 1 naming the holder and its ticket, and queues nothing", async () => {
    seams();
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const first = await cliTicket(dbPath, "acme");
    const second = await cliTicket(dbPath, "acme");

    const a = await dispatch(dbPath, repo, first);
    expect(a.code).toBe(0);
    expect(await holderOf(dbPath, "repo:acme")).toBe(`build-${first}`);
    const firstRef = (await rows(dbPath))[0]!.ticket_ref;

    const b = await dispatch(dbPath, repo, second);
    expect(b.code).toBe(1);
    expect(b.err).toContain(`repo:acme held by build-${first} for ${firstRef}; one builder per repo by default`);
    expect(b.err).toContain("Nothing was queued");
    expect(b.err).toContain("--parallel '<why>'");
    expect(b.err).toContain("wait until the blocking row lands or fails");
    expect(b.err).toContain("--parallel does not bypass admission");
    expect(b.err).toContain("A held slot blocks launch even if the preview says 'scope: start'");
    expect(b.err).toContain(`ob spinoff overlap ${second} --explain-scope`);
    expect(b.launches).toHaveLength(0);
    expect(await rows(dbPath)).toHaveLength(1);
  });

  test("--parallel launches it without the slot and puts the reason on the trail, bound to the row", async () => {
    seams();
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const first = await cliTicket(dbPath, "acme");
    const second = await cliTicket(dbPath, "acme");
    expect((await dispatch(dbPath, repo, first)).code).toBe(0);

    const r = await dispatch(dbPath, repo, second, "--parallel", "different files, the owner said go");
    expect(r.code).toBe(0);
    expect(r.launches).toHaveLength(1);
    expect(await holderOf(dbPath, "repo:acme")).toBe(`build-${first}`);
    const db = openDb(dbPath);
    try {
      const row = (await listSpinoffs(db)).find((x) => x.branch === `build-${second}`)!;
      expect(row.status).toBe("launched");
      const override = (await decisionsForItem(db, second)).find((d) => d.to === "parallel");
      expect(override?.from).toBe("repo-slot");
      expect(override?.note).toBe("different files, the owner said go");
      expect(override?.spinoff_row).toBe(row.id);
    } finally {
      db.close();
    }
  });

  test("a blank --parallel is a usage error and queues nothing", async () => {
    seams();
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const id = await cliTicket(dbPath, "acme");
    for (const why of ["", "  "]) {
      const r = await dispatch(dbPath, repo, id, "--parallel", why);
      expect(r.code).toBe(2);
      expect(r.err).toContain("--parallel needs a reason");
    }
    expect(await rows(dbPath)).toHaveLength(0);
  });

  test("a dispatch into another project is not refused", async () => {
    seams();
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const a = await cliTicket(dbPath, "acme");
    const b = await cliTicket(dbPath, "zeta");
    expect((await dispatch(dbPath, repo, a)).code).toBe(0);
    expect((await dispatch(dbPath, repo, b)).code).toBe(0);
    expect(await holderOf(dbPath, "repo:acme")).toBe(`build-${a}`);
    expect(await holderOf(dbPath, "repo:zeta")).toBe(`build-${b}`);
  });

  test("flake, spike and project-less tickets neither take the slot nor are refused by it", async () => {
    seams();
    const dbPath = freshDbPath();
    const repo = fakeRepoDir();
    const plain = await cliTicket(dbPath, "acme");
    expect((await dispatch(dbPath, repo, plain)).code).toBe(0);
    const flake = await cliTicket(dbPath, "acme", { priority: PRIORITY_FLAKE });
    const spike = await cliTicket(dbPath, "acme", { tags: ["spike"] });
    for (const id of [flake, spike]) {
      const r = await dispatch(dbPath, repo, id);
      expect(r.code, r.err).toBe(0);
    }
    expect(await holderOf(dbPath, "repo:acme")).toBe(`build-${plain}`);

    // with no project there is no slot at all
    const dbPath2 = freshDbPath();
    const loose = await cliTicket(dbPath2, null);
    const loose2 = await cliTicket(dbPath2, null);
    expect((await dispatch(dbPath2, repo, loose)).code).toBe(0);
    expect((await dispatch(dbPath2, repo, loose2)).code).toBe(0);
    const db = openDb(dbPath2);
    try {
      const all = (await db.query("SELECT resource FROM lease").all()) as Array<{ resource: string }>;
      expect(all.filter((l) => l.resource.startsWith("repo:"))).toEqual([]);
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// The claim, and every path that frees the slot.

function storeFixture(): { db: ReturnType<typeof freshDb>; repo: string } {
  seams();
  const db = freshDb();
  const repo = join(mkdtempSync(join(tmpdir(), "ob-repo-slot-store-")), "acme");
  mkdirSync(join(repo, ".git"), { recursive: true });
  cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
  return { db, repo };
}

async function queue(db: ReturnType<typeof freshDb>, repo: string, ref: string, trialLeg?: "a" | "b"): Promise<SpinoffRow> {
  const branch = `ob-${ref}${trialLeg === "b" ? "-b" : ""}`;
  const worktree = `${repo}.${branch}`;
  mkdirSync(worktree, { recursive: true });
  cleanup.push(() => rmSync(worktree, { recursive: true, force: true }));
  return (await enqueueSpinoff(db, { ticketRef: ref, repo, branch, worktree, mode: "interactive", brief: "do it", launcher: "t3", trialLeg })).row;
}

/** Queue and claim a row the way a launch does; registers its agent as the builder would. */
async function claimed(db: ReturnType<typeof freshDb>, repo: string, ref: string, trialLeg?: "a" | "b"): Promise<SpinoffRow> {
  const row = await queue(db, repo, ref, trialLeg);
  const out = await claimSpinoffRow(db, row.id);
  expect(out.error).toBeNull();
  const id = builderIdOf(row);
  await registerAgent(db, { id, ticket: ref, branch: builderIdOf(row), worktree: row.worktree, status: "working", ttlS: 900 });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = ? WHERE id = ?").run(id, row.id);
  return { ...out.claimed!, status: "launched", agent_id: id };
}

describe("the claim takes repo:<project id>", () => {
  test("with the ticket and worktree leases, under the builder, at the agent TTL; a second claim in the project is refused", async () => {
    const { db, repo } = storeFixture();
    const a = await claimed(db, repo, await ticket(db, "acme"));
    const hold = await liveHold(db, "repo:acme");
    expect(hold?.holder).toBe(builderIdOf(a));
    expect(hold?.ttl_s).toBe(900); // the builder's own lease TTL, renewed by its heartbeat
    expect((await liveHold(db, `ticket:${a.ticket_ref.toLowerCase()}`))?.holder).toBe(builderIdOf(a));

    const second = await ticket(db, "acme");
    const b = await queue(db, repo, second);
    const out = await claimSpinoffRow(db, b.id);
    expect(out.error).toContain(`repo:acme held by ${builderIdOf(a)} for ${a.ticket_ref}; one builder per repo by default`);
    // one transaction with ticket: and worktree:, so the refused row took none of its own keys
    expect(await liveHold(db, `ticket:${second.toLowerCase()}`)).toBeNull();
  });

  test("trial leg a takes it and leg b neither takes it nor is refused by it", async () => {
    const { db, repo } = storeFixture();
    const id = await ticket(db, "acme");
    const a = await claimed(db, repo, id, "a");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(a));
    const b = await queue(db, repo, id, "b");
    expect((await claimSpinoffRow(db, b.id)).error).toBeNull();
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(a));
  });

  test("trial leg b takes it as the single build when no leg a is live", async () => {
    const { db, repo } = storeFixture();
    const b = await claimed(db, repo, await ticket(db, "acme"), "b");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(b));
  });

  test("a voided --parallel pair's leg b builds alone under leg a's override", async () => {
    const { db, repo } = storeFixture();
    await claimed(db, repo, await ticket(db, "acme"));
    const id = await ticket(db, "acme");
    const a = await queue(db, repo, id, "a");
    await recordParallel(db, a, "his call");
    orm(db).update(spinoff).set({ status: "failed" }).where(eq(spinoff.id, a.id)).run();
    const b = await queue(db, repo, id, "b");
    expect((await claimSpinoffRow(db, b.id)).error).toBeNull();
  });

  test("an older pair's --parallel does not carry to a later pair's leg b", async () => {
    const { db, repo } = storeFixture();
    const id = await ticket(db, "acme");
    const old = await queue(db, repo, id, "a");
    await recordParallel(db, old, "his call");
    orm(db).update(spinoff).set({ status: "failed" }).where(eq(spinoff.id, old.id)).run();
    const a = await queue(db, repo, id, "a");
    orm(db).update(spinoff).set({ status: "failed" }).where(eq(spinoff.id, a.id)).run();
    const b = await queue(db, repo, id, "b");
    expect((await claimSpinoffRow(db, b.id)).error).toBeNull();
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(b));
  });

  test("a pending row of a held project stays pending through a drain, and launches once the holder hands off", async () => {
    const { db, repo } = storeFixture();
    const t3 = installFakeT3([repo]);
    cleanup.push(t3.restore);
    const a = await claimed(db, repo, await ticket(db, "acme"));
    const b = await queue(db, repo, await ticket(db, "acme"));
    await drainSpinoffs(db);
    expect((await getSpinoffRow(db, b.id))!.status).toBe("pending");
    expect(t3.launches).toHaveLength(0);

    await markSpinoffReady(db, a);
    await drainSpinoffs(db);
    expect((await getSpinoffRow(db, b.id))!.status).toBe("launched");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(b));
  });
});

describe("the slot is freed when the build ends", () => {
  async function nextClaims(db: ReturnType<typeof freshDb>, repo: string): Promise<void> {
    expect(await liveHold(db, "repo:acme")).toBeNull();
    const next = await queue(db, repo, await ticket(db, "acme"));
    expect((await claimSpinoffRow(db, next.id)).error).toBeNull();
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(next));
  }

  test("by the handoff", async () => {
    const { db, repo } = storeFixture();
    const row = await claimed(db, repo, await ticket(db, "acme"));
    expect((await markSpinoffReady(db, row)).row.status).toBe("ready-for-gate");
    await nextClaims(db, repo);
  });

  test("by a failed launch", async () => {
    const { db, repo } = storeFixture();
    const t3 = installFakeT3([repo], () => {
      throw new Error("T3 refused the launch");
    });
    cleanup.push(t3.restore);
    await queue(db, repo, await ticket(db, "acme"));
    expect((await drainSpinoffs(db)).failed).toHaveLength(1);
    t3.restore();
    await nextClaims(db, repo);
  });

  test("by reclaim", async () => {
    const { db, repo } = storeFixture();
    const row = await queue(db, repo, await ticket(db, "acme"));
    expect((await claimSpinoffRow(db, row.id)).error).toBeNull();
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(row));
    db.query("DELETE FROM lease WHERE resource = ?").run(`spinoff:${row.id}`);
    orm(db).update(spinoff).set({ launched_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString() }).where(eq(spinoff.id, row.id)).run();
    expect((await reclaimSpinoffs(db)).map((e) => e.id)).toEqual([row.id]);
    await nextClaims(db, repo);
  });

  test("by ob spinoff abandon", async () => {
    const { db, repo } = storeFixture();
    const row = await claimed(db, repo, await ticket(db, "acme"));
    await abandonSpinoff(row, {
      commitsAhead: () => 0,
      stopThread: async () => ({ interrupted: true, settled: true, error: null }),
      stamp: async () => null,
      finishAgent: async (id) => ({ ...(await finishAgent(db, id)), error: null }),
    });
    await nextClaims(db, repo);
  });
});

describe("going back to building retakes the slot, best effort", () => {
  test("a send back retakes a free slot", async () => {
    const { db, repo } = storeFixture();
    const a = await claimed(db, repo, await ticket(db, "acme"));
    const handed = (await markSpinoffReady(db, a)).row;
    expect(await liveHold(db, "repo:acme")).toBeNull();
    expect((await markSpinoffSentBack(db, handed)).status).toBe("launched");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(a));
  });

  test("a send back and a resume go on without it, naming the holder, when another builder took it", async () => {
    const { db, repo } = storeFixture();
    const a = await claimed(db, repo, await ticket(db, "acme"));
    const handed = (await markSpinoffReady(db, a)).row;
    const b = await claimed(db, repo, await ticket(db, "acme"));

    expect((await markSpinoffSentBack(db, handed)).status).toBe("launched");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(b));

    const again = (await markSpinoffReady(db, (await getSpinoffRow(db, a.id))!)).row;
    expect((await markSpinoffResumed(db, again, { note: "the rest of the ticket" })).status).toBe("launched");
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(b));
  });
});

describe("the API says who holds the slot", () => {
  test("a send back through the API returns the line naming the holder, for the client to print", async () => {
    const { db, repo } = storeFixture();
    const a = await claimed(db, repo, await ticket(db, "acme"));
    await markSpinoffReady(db, a);
    const b = await claimed(db, repo, await ticket(db, "acme"));
    const res = await spinoffSendBack(asStore(db), { id: a.id, note: "fix the test" });
    expect(res.row.status).toBe("launched");
    expect(res.repo_slot).toContain(`send back #${a.id} goes on without the repo slot: repo:acme held by ${builderIdOf(b)} for ${b.ticket_ref}`);
  });
});

describe("a split client's --parallel dispatch", () => {
  test("launches while another builder holds the slot, though its replica has not seen the trail line yet", async () => {
    const { db, repo } = storeFixture();
    const a = await claimed(db, repo, await ticket(db, "acme"));
    const second = await ticket(db, "acme");
    // The server queued the row and recorded the --parallel on its trail; this machine's replica holds the row
    // and the holder's repo:acme lease, but not that trail line.
    const row = await queue(db, repo, second);
    expect((await decisionsForItem(db, second)).some((d) => d.to === "parallel")).toBe(false);
    await setConfig(db, "repo_checkouts", JSON.stringify({ acme: repo })); // only a slug crosses the wire
    const sent: string[][] = [];
    const answer = (argv: string[]): string =>
      argv[1] === "queue" ? JSON.stringify({ row, deduped: false })
      : argv[1] === "claim" ? JSON.stringify({ claimed: { ...row, status: "launching" }, error: null })
      : "{}";
    const t3 = installFakeT3([repo]);
    cleanup.push(t3.restore);
    const ctx = {
      db,
      store: asStore(db),
      dbPath: ":memory:",
      mode: "json",
      flags: { repo, branch: row.branch, worktree: row.worktree, brief: "do it", "no-check": "a test", parallel: "different files" },
      args: [second],
      remote: { write: (argv: string[]) => (sent.push(argv), { ok: true, stdout: answer(argv) }) },
    } as unknown as Ctx;
    await cmdSpinoff(ctx);
    expect(sent[0]!.slice(0, 3)).toEqual(["spinoff", "queue", second]);
    expect(sent[0]!.join(" ")).toContain("--parallel different files");
    expect(sent.some((argv) => argv[1] === "claim")).toBe(true);
    expect(t3.launches).toHaveLength(1);
    expect((await liveHold(db, "repo:acme"))?.holder).toBe(builderIdOf(a));
  });
});
