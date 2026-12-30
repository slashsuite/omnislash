import { expect, jest, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { freshDb, freshDbPath, registerTestProject, runCli } from "./helpers.ts";
import { installFakeT3 } from "./fake-t3.ts";
import { addTeam } from "../src/team.ts";
import { createItem } from "../src/items.ts";
import { storeRoleBackend, startRoleRun } from "../src/commands/role.ts";
import { storeBuildReads } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { clientRequestIdFor } from "../src/t3/dispatch.ts";
import { t3BaseUrl } from "../src/t3/client.ts";
import { groupBuild, buildMembership, teamGroups, skipReason, teamGroup } from "../src/t3/thread-group.ts";

const slash = { name: "slash", icon: "⚔️", display_name: "Slash", members: ["web", "app"], machines: [], threads: [], created_at: "" };
const projects = [
  { id: "web", name: "Website", team_name: "slash" },
  { id: "app", name: "App", team_name: "slash" },
  { id: "trees", name: "Trees", team_name: "igrow" },
  { id: "loose", name: "Loose", team_name: null },
];
const binding = { threadId: "bound", proof: "bound", here: true, active: true };

test("team UUID is stable across labels and local project IDs", () => {
  const group = teamGroup(slash);
  expect(group).toEqual({ id: "d85b17d8-ecc1-5962-b636-500f40a8c964", name: "Slash", icon: { kind: "emoji", emoji: "⚔️" } });
  expect(teamGroup({ name: "slash", icon: null, display_name: " " })).toEqual({ id: group.id, name: "slash" });
  expect(teamGroup({ ...slash, name: "igrow" }).id).not.toBe(group.id);
});

test("both project identities must resolve uniquely and still belong to the same visible team", () => {
  const reason = (repo: string, item: string | null, dirs = {}, visible = projects, team = slash) =>
    skipReason(team, { ...binding, membership: buildMembership(repo, item, visible, dirs) });
  expect(reason("app", "web")).toBeNull();
  expect(reason("app", "Website")).toBe("unknown membership");

  expect(reason("/else/app", "app", { app: "/src/app" })).toBe("unknown membership");
  expect(reason("app", "app", { app: process.cwd(), trees: "." })).toBe("ambiguous membership");
  const root = mkdtempSync(join(tmpdir(), "checkout-"));
  try {
    const custom = join(root, "custom");
    mkdirSync(join(custom, ".git"), { recursive: true });
    for (const repo of [custom, "app"]) {
      expect(buildMembership(repo, "app", projects, { app: custom }, root).team).toBe("slash");
    }
    const checkout = join(root, "dev", "app");
    mkdirSync(join(checkout, ".git"), { recursive: true });
    expect(buildMembership(checkout, "app", projects, {}, root).team).toBe("slash");
    const missing = join(root, "missing", "app");
    expect(buildMembership(missing, "app", projects, {}, join(root, "missing")).reason).toBe("unknown membership");
    expect(buildMembership(missing, "app", projects, { app: missing }, root).reason).toBe("unknown membership");
    const mapped = { trees: checkout };
    for (const repo of ["app", "trees", checkout]) {
      expect(buildMembership(repo, "app", projects, mapped, root).reason).toBe("ambiguous membership");
    }
    const alias = join(root, "alias");
    symlinkSync(root, alias, "dir");
    expect(reason("app", "app", { app: root, trees: alias })).toBe("ambiguous membership");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  expect(reason("trees", "app")).toBe("conflicting membership");
  expect(reason("app", null)).toBe("unknown membership");
  expect(reason("loose", "app")).toBe("unknown membership");
  expect(reason("app", "web", {}, projects.slice(1))).toBe("unknown membership");
  expect(reason("app", "web", {}, projects.slice(0, 1))).toBe("unknown membership");
  expect(reason("app", "web", {}, projects, { ...slash, members: ["app"] })).toBe("unknown membership");
  expect(reason("trees", "app", { app: "/src/app", trees: "/src/app" }, projects.slice(0, 2))).toBe("unknown membership");
  expect(reason("app", "app", { app: "/src/app", trees: "/src/app/" }, projects.slice(0, 2))).toBe("unknown membership");
  expect(reason("app", "app", { app: "/src/app", trees: "/src/app/" })).toBe("ambiguous membership");
  expect(reason("app", "web", { app: "/src/app", trees: "/src/app" })).toBe("ambiguous membership");
  expect(reason("web", "app", {}, [...projects, { id: "extra", name: "app", team_name: "slash" }])).toBe("ambiguous membership");
});

test("proof is specific to the active local binding", () => {
  expect(skipReason(slash, binding)).toBeNull();
  expect(skipReason(slash, { ...binding, here: false })).toBe("other host");
  expect(skipReason(slash, { ...binding, active: false })).toBe("inactive");
  expect(skipReason(slash, { ...binding, proof: "previous" })).toBe("unverified");
  expect(skipReason(slash, { ...binding, proof: null })).toBe("unverified");
});

test("team show can preview without a T3 connection or a change to normal output", async () => {
  const db = freshDbPath();
  await runCli(db, ["t3", "team", "add", "slash"]);
  const show = ["t3", "team", "show", "slash"];
  const before = await runCli(db, show);
  const preview = await runCli(db, [...show, "--preview-groups"]);
  expect(preview.err).toBe("");
  expect(preview.out).toContain("Group preview");
  expect(preview.out).toContain("group metadata unknown");
  expect(preview.out).toContain("No open threads");
  const json = await runCli(db, [...show, "--preview-groups", "--json"]);
  expect(JSON.parse(json.out).group_preview.unknown).toEqual(["group metadata"]);
  expect(await runCli(db, show)).toEqual(before);
});

test("independent clients converge across projects, preserve existing metadata and skip unrelated threads", async () => {
  const a = installFakeT3(["/src/web"]);
  const b = installFakeT3(["/src/app"]);
  const open = async (fake: typeof a, repo: string, host: string) => {
    const db = freshDb();
    const backend = storeRoleBackend(db);
    backend.host = () => host;
    backend.team.cwdRepo = async () => "/src/" + repo;
    const reads = storeBuildReads(db);
    await addTeam(db, { name: "slash", display_name: "Slash", icon: "⚔️" });
    await registerTestProject(db, { name: repo, team: "slash", kind: "side" });
    const item = await createItem(db, { type: "task", title: "test", projectId: repo });
    const { threadId } = await fake.seam.launch({
      title: "Unrelated title", modelSelection: { instanceId: "fake", model: "example" }, clientRequestId: clientRequestIdFor(1),
    });
    db.query("INSERT INTO spinoff (id, ticket_ref, item_id, repo, branch, worktree, mode, brief, status, request_at, launcher, t3_host, t3_thread_id) VALUES (1, ?, ?, ?, 'test', ?, 'interactive', 'test', 'launched', ?, 't3', ?, ?)")
      .run(item, item, repo, tmpdir(), new Date().toISOString(), t3BaseUrl(), threadId);
    const team = (await reads.team("slash"))!;
    const restricted = await teamGroups(team, async () => [], {
      ...reads,
      rows: async () => (await reads.rows()).map(row => ({ ...row, repo: "/src/custom" })),
      projects: async () => { throw new Error("forbidden"); },
      checkouts: async () => ({}),
    }, "preview");
    expect(restricted.threads).toEqual([{ source: "build #1", thread_id: threadId, eligible: false, reason: "unknown membership" }]);
    expect(fake.groups).toHaveLength(0);
    const bind = () => groupBuild(reads, 1, threadId, { seam: fake.seam });
    await Promise.all([startRoleRun(backend, "slash", repo === "web" ? "architect" : "muse", fake.seam), bind()]);
    expect(fake.groups.map(g => g.group)).toEqual([teamGroup(slash), teamGroup(slash)]);
    await bind();
    expect(fake.groups).toHaveLength(2);
    return { db, backend, bind };
  };
  try {
    const [first, second] = await Promise.all([open(a, "web", "one"), open(b, "app", "two")]);
    const existing = { ...teamGroup(slash), name: "Custom", icon: { kind: "monogram" as const, text: "S", color: "red" } };
    a.threads[0]!.group = existing;
    a.threads[1]!.group = { id: "personal", name: "Slash" };
    await startRoleRun(first.backend, "slash", "architect", a.seam);
    expect(a.threads[1]!.group.id).toBe("personal");
    await startRoleRun(first.backend, "slash", "sentinel", a.seam);
    expect(a.groups.at(-1)!.group).toEqual(existing);
    await addTeam(second.db, { name: "igrow", display_name: "IGrow" });
    await startRoleRun(second.backend, "igrow", "sentinel", b.seam);
    expect(b.groups.at(-1)!.group.name).toBe("IGrow");
    expect(b.groups.at(-1)!.group.id).not.toBe(existing.id);

    const thread = a.threads[0]!;
    thread.group = null;
    const list = a.seam.list;
    const history: number[] = [];
    a.seam.list = async opts => {
      if (opts.allProjects && opts.settled === false && opts.archived === false && !opts.statuses) return list(opts);
      const cursor = opts.cursor ?? 0;
      history.push(cursor);
      return { projectId: "old", threads: [{ ...(await list({})).threads[0]!, threadId: "past-" + cursor, settled: true }],
        total: 9582, nextCursor: cursor + 1 };
    };
    await first.bind();
    expect(history).toEqual([]);
    expect(a.groups.at(-1)).toEqual({ threadId: thread.threadId, group: existing });
    thread.group = null;
    a.seam.list = async opts => {
      const page = await list(opts);
      thread.group = { id: "manual", name: "⚔️ Slash · architect" };
      return page;
    };
    await first.bind();
    expect(thread.group).toMatchObject({ id: "manual" });
    a.seam.list = list;
    thread.group = null;
    const capable = a.seam.supportsGrouping!;
    for (const probe of [async () => false, async () => { throw new Error("offline"); }]) {
      a.seam.supportsGrouping = probe;
      await first.bind();
      expect(thread.group).toBeNull();
    }
    delete a.seam.supportsGrouping;
    delete thread.group;
    await first.bind();
    a.seam.supportsGrouping = capable;
    const page = await list({});
    const [loose, manual, managed] = page.threads;
    for (const bad of [
      { ...page, total: undefined },
      ...[{ archived: true }, { settled: true }, { settledAt: "past" }, { archivedAt: "past" }].map(fields =>
        ({ ...page, threads: [loose!, manual!, { ...managed!, ...fields }] })),
      { ...page, total: 4 }, { ...page, nextCursor: 0 }, { ...page, nextCursor: 4 },
      { ...page, total: 2, threads: [loose!, { ...manual!, group: { id: "", name: "bad" } }] },
      { ...page, threads: [loose!, { ...manual!, group: teamGroup(slash) }, managed!] },
      { ...page, total: 1, threads: [{ ...loose!, group: manual!.group! }] },
      { ...page, total: 1, threads: [manual!] },
      { ...page, total: 1, threads: [{ ...loose!, projectId: "different" }] },
      { ...page, total: 1, threads: [{ ...loose!, creationSource: {} }] },
      { ...page, total: 1, threads: [{ threadId: thread.threadId }] },
    ]) {
      a.seam.list = async () => bad as typeof page;
      await first.bind();
    }
    let pages = 0;
    a.seam.list = async () => ({
      ...page, total: 101, threads: [{ ...loose!, threadId: String(pages) }], nextCursor: ++pages,
    });
    await first.bind();
    expect(pages).toBe(100);
    const original = a.seam.read;
    a.seam.list = list;
    for (const partial of [
      { threadId: thread.threadId }, { ...thread, archived: null }, { ...thread, group: false },
      { ...thread, parentThreadId: {} }, { ...thread, itemCount: -1 },
    ]) {
      a.seam.read = async id => ({ ...await original(id), thread: partial as typeof thread });
      await first.bind();
    }
    a.seam.read = original;
    expect(a.groups).toHaveLength(4);
    const cursors: number[] = [];
    a.seam.list = async opts => {
      expect(opts).toMatchObject({ allProjects: true, archived: false, settled: false });
      cursors.push(opts.cursor!);
      const compact = { ...loose!, settledAt: null };
      Reflect.deleteProperty(compact, "settled");
      return { ...page, threads: opts.cursor ? [managed!] : [compact, manual!], nextCursor: opts.cursor ? null : 2 };
    };
    await first.bind();
    expect(cursors).toEqual([0, 2]);
    expect(a.groups.at(-1)).toEqual({ threadId: thread.threadId, group: existing });
    thread.group = null;
    a.seam.list = async opts => {
      first.db.query("UPDATE spinoff SET status = 'failed'").run();
      return list(opts);
    };
    await first.bind();
    expect(thread.group).toBeNull();
    first.db.query("UPDATE spinoff SET status = 'launched'").run();
    a.seam.list = list;
    const waiting = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    a.seam.list = async opts => {
      started.resolve();
      await waiting.promise;
      return list(opts);
    };
    jest.useFakeTimers();
    try {
      const reads = storeBuildReads(first.db);
      const rows = await reads.rows();
      const stalled = Promise.withResolvers<typeof rows>();
      let continued = false;
      const late = groupBuild({
        ...reads,
        rows: () => stalled.promise,
        itemProject: async () => { continued = true; return "web"; },
      }, 1, thread.threadId, { seam: a.seam });
      jest.advanceTimersByTime(3100);
      await late;
      stalled.resolve(rows);
      await Promise.resolve();
      expect(continued).toBe(false);
      const probing = Promise.withResolvers<AbortSignal>();
      a.seam.supportsGrouping = async signal => {
        probing.resolve(signal);
        await waiting.promise;
        return true;
      };
      const stalledProbe = first.bind();
      const signal = await probing.promise;
      jest.advanceTimersByTime(3100);
      await stalledProbe;
      expect(signal.aborted).toBe(true);
      a.seam.supportsGrouping = capable;
      const delayed = first.bind();
      await started.promise;
      jest.advanceTimersByTime(3100);
      await delayed;
      waiting.resolve();
      await Promise.resolve();
    } finally {
      jest.useRealTimers();
      a.seam.list = list;
    }
    thread.archived = true;
    await first.bind();
    thread.archived = false;
    thread.movedTo = { environmentId: "other", threadId: "moved" };
    await first.bind();
    thread.movedTo = null;
    const read = a.seam.read;
    a.seam.read = async id => ({ ...await read(id), thread: { ...thread, threadId: "different" } });
    await first.bind();
    a.seam.read = read;
    for (const change of ["t3_host = 'https://other.invalid'", "status = 'failed'", "status = 'launched', t3_thread_id = 'replacement'"]) {
      first.db.query("UPDATE spinoff SET t3_host = ?, " + change).run(t3BaseUrl());
      await first.bind();
    }
    expect(a.groups).toHaveLength(5);
    first.db.close();
    second.db.close();
  } finally {
    b.restore();
    a.restore();
  }
});
