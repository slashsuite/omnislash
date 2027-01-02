



import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, type CliResult, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { markRoleRun, updateRoleRun, type RoleRun } from "../../../apps/cli/src/role-run.ts";
import { sendRoleMessage, type RoleMessage } from "../../../apps/cli/src/inbox.ts";
import { registerAgent } from "../../cli-coord/src/agent.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { weekdayElapsedPercent } from "../../../apps/cli/src/commands/usage.ts";
import { readPacing, renderRoleBrief, roleBriefStoreFacts, rowAwaitsOwner, type RoleBriefFacts } from "../../../apps/cli/src/role-brief.ts";
import { markRoleStepSent, type RoleStep } from "../../../apps/cli/src/role-step.ts";

const scratch = mkdtempSync(join(tmpdir(), "ob-role-brief-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SECTIONS = [
  "## Team",
  "## Pacing",
  "## Rows in flight",
  "## PRs to gate",
  "## Unread inbox",
  "## Open asks for the owner",
  "## Next three",
  "## Skill",
  "## Note from the last run",
];

/** The body under one `## ` heading, up to the next. Pure. */
function sectionOf(text: string, heading: string): string[] {
  const lines = text.split("\n");
  const at = lines.indexOf(heading);
  if (at < 0) throw new Error(`no ${heading} in:\n${text}`);
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.startsWith("## ")) break;
    out.push(l);
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

function message(id: number, body: string): RoleMessage {
  return {
    id,
    team: "t",
    role: "architect",
    from_actor: "owner",
    kind: "message",
    ref: null,
    body,
    client_key: null,
    created_at: "2026-11-19T00:00:00.000Z",
    read_at: null,
    read_by: null,
    withdrawn_at: null,
  };
}

function emptyFacts(): RoleBriefFacts {
  return {
    team: { name: "t", display_name: null, icon: null },
    role: "architect",
    projects: [],
    threads: [],
    rows: [],
    inbox: [],
    asks: [],
    next: [],
    next_total: 0,
    note: null,
    pacing: { known: false, reason: "no readable usage cache at /nowhere" },
    gate: [],
  };
}

/** Every list well over its cap, and a 40-line note of long lines. */
function maximalFacts(): RoleBriefFacts {
  const n = (k: number) => Array.from({ length: k }, (_, i) => i + 1);
  return {
    team: { name: "slash", display_name: "Slash", icon: "⚔️" },
    role: "sentinel",
    projects: n(14).map((i) => ({ id: `p${i}`, name: `p${i}`, stage: "alpha" })),
    threads: [
      { role: "architect", agent_id: "architect-slash", thread_id: "thread-a" },
      { role: "sentinel", agent_id: "sentinel-slash", thread_id: "thread-s" },
      { role: "muse", agent_id: "muse-slash", thread_id: "thread-m" },
    ],
    rows: n(25).map((i) => ({ id: i, ticket_ref: `PS-${i}`, status: "launched", tier: "complex", complexity: 8, branch: `ps-${i}`, worktree: `/w/ps-${i}`, repo: "p1" })),
    inbox: n(30).map((i) => message(i, `${"x".repeat(400)}\nsecond line`)),
    asks: n(12).map((i) => ({ id: `ps-${i}`, note: "is the empty-state wording right?" })),
    next: n(3).map((i) => ({ ref: `PS-${100 + i}`, priority: "high", title: `queued item ${i}` })),
    next_total: 40,
    note: { run_id: 7, note_at: "2026-11-19T00:00:00.000Z", body: n(40).map((i) => `note line ${i} ${"y".repeat(90)}`).join("\n") },
    pacing: { known: true, used_percent: 44, elapsed_percent: 22, resets_at: "2026-11-24T00:00:00Z", ahead: true },
    gate: n(18).map((i) => ({ ref: `PS-${i}`, branch: `ps-${i}`, state: "State: landable\nGate: green", missing: false })),
  };
}

describe("renderRoleBrief", () => {
  test("prints the nine sections in order, with every fact in its section", () => {
    const f = maximalFacts();
    f.rows = f.rows.slice(0, 2);
    f.gate = [
      { ref: "PS-1", branch: "ps-1", state: "State: landable\nGate: green", missing: false },
      { ref: "PS-2", branch: "ps-2", state: null, missing: true },
    ];
    f.inbox = [message(3, "first line\nsecond line")];
    f.asks = [{ id: "ps-4", note: "which wording?" }];
    f.projects = f.projects.slice(0, 2);
    f.next_total = 3;
    f.note = { run_id: 2, note_at: "2026-11-19T00:00:00.000Z", body: "keep the gate green\nwatch PS-9\n" };
    const text = renderRoleBrief(f);
    const at = SECTIONS.map((s) => text.split("\n").indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text.split("\n")[0]).toBe("# Brief for slash sentinel");
    expect(sectionOf(text, "## Team")).toEqual([
      "slash (Slash); you are the sentinel",
      "Threads: architect thread-a, sentinel thread-s, muse thread-m",
      "Project p1: alpha",
      "Project p2: alpha",
    ]);
    expect(sectionOf(text, "## Pacing")).toEqual(["44% used, 22% of the week gone, resets 2026-11-24T00:00:00Z; ahead"]);
    expect(sectionOf(text, "## Rows in flight")).toEqual(["PS-1 building, complexity 8/10, branch ps-1", "PS-2 building, complexity 8/10, branch ps-2"]);
    expect(sectionOf(text, "## PRs to gate")).toEqual(["PS-1 ps-1: State: landable", "PS-2 ps-2: worktree missing"]);
    expect(sectionOf(text, "## Unread inbox")).toEqual(["#3 from owner (message): first line"]);
    expect(sectionOf(text, "## Open asks for the owner")).toEqual(["ps-4: which wording?"]);
    expect(sectionOf(text, "## Next three")).toEqual(["PS-101 high: queued item 1", "PS-102 high: queued item 2", "PS-103 high: queued item 3"]);
    expect(sectionOf(text, "## Skill")).toEqual(["Load /ob-sentinel."]);
    expect(sectionOf(text, "## Note from the last run")).toEqual(["keep the gate green", "watch PS-9"]);
  });

  test("OS-213: a day focus renders after Team with its body and tickets; a theme item with no ticket tag has no ticket lines", () => {
    const focus = { ref: "OB-1", title: "Focus for 2026-11-26: x", body: "why\n", ticket_tag: "focus:jacobus", tickets: [{ ref: "PS-1", priority: "high", title: "a" }], elsewhere: 0 };
    const text = renderRoleBrief({ ...emptyFacts(), focus });
    expect(sectionOf(text, "## Today's focus")).toEqual(["OB-1: Focus for 2026-11-26: x", "why", "Your team's tickets in it (tagged focus:jacobus):", "PS-1 high: a"]);
    const theme = renderRoleBrief({ ...emptyFacts(), focus: { ...focus, body: null, ticket_tag: null, tickets: [] } });
    expect(sectionOf(theme, "## Today's focus")).toEqual(["OB-1: Focus for 2026-11-26: x"]);
    const long = renderRoleBrief({ ...emptyFacts(), focus: { ...focus, body: Array.from({ length: 25 }, (_, i) => `l${i}`).join("\n"), tickets: [] } });
    const lines = sectionOf(long, "## Today's focus");
    expect(lines).toContain("+5 more lines (`ob show OB-1`)");
    expect(lines.slice(-2)).toEqual(["Your team's tickets in it (tagged focus:jacobus):", "none"]);
  });

  test("OS-213: without a day focus the brief is exactly as before", () => {
    const text = renderRoleBrief(emptyFacts());
    expect(renderRoleBrief({ ...emptyFacts(), focus: null })).toBe(text);
    expect(text).not.toContain("Today's focus");
  });

  test("open planned steps render before Next three, each with its ticket and the runs it was sent to; none, no section", () => {
    const step = (id: number, sent: number[], ticket: string | null): RoleStep => ({
      id,
      team: "t",
      role: "architect",
      body: `step ${id}`,
      ticket_ref: ticket,
      written_by_run: 1,
      created_at: "2026-11-19T00:00:00.000Z",
      sent_runs: sent,
      closed_at: null,
      close_reason: null,
      close_note: null,
    });
    const text = renderRoleBrief({ ...emptyFacts(), steps: [step(1, [], "APP-12"), step(2, [4], null), step(3, [4, 5], "APP-13")] });
    expect(sectionOf(text, "## Planned next steps")).toEqual(["#1 step 1 [APP-12]", "#2 step 2 (sent to runs 4)", "#3 step 3 [APP-13] (sent to runs 4, 5; sent twice, not done)"]);
    const lines = text.split("\n");
    expect(lines.indexOf("## Planned next steps")).toBeLessThan(lines.indexOf("## Next three"));
    expect(renderRoleBrief({ ...emptyFacts(), steps: [] })).toBe(renderRoleBrief(emptyFacts()));
  });

  test("a spike row waiting on the owner's review says so in Rows in flight", () => {
    const f = maximalFacts();
    f.rows = [{ ...f.rows[0]!, ticket_ref: "APP-12", branch: "app-12", owner_review: true }];
    expect(sectionOf(renderRoleBrief(f), "## Rows in flight")).toEqual(["APP-12 building, complexity 8/10, branch app-12, waiting on owner review"]);
  });

  test("a row waits on the owner's review only when its item is a spike tagged needs-owner", async () => {
    const db = openDb(freshDbPath());
    try {
      const store = sqliteStoreFor(db);
      const held = await createItem(store, { type: "task", title: "a held spike", tags: ["spike", "needs-owner"] });
      const plain = await createItem(store, { type: "task", title: "a spike", tags: ["spike"] });
      const tagOnly = await createItem(store, { type: "task", title: "a task", tags: ["needs-owner"] });
      expect(await rowAwaitsOwner(store, { ticket_ref: "APP-12", item_id: held })).toBe(true);
      expect(await rowAwaitsOwner(store, { ticket_ref: "APP-13", item_id: plain })).toBe(false);
      expect(await rowAwaitsOwner(store, { ticket_ref: "APP-14", item_id: tagOnly })).toBe(false);
    } finally {
      db.close();
    }
  });

  test("empty sections say none, and a missing note says none", () => {
    const text = renderRoleBrief(emptyFacts());
    for (const s of ["## Rows in flight", "## PRs to gate", "## Unread inbox", "## Open asks for the owner", "## Next three", "## Note from the last run"]) {
      expect(sectionOf(text, s)).toEqual(["none"]);
    }
    expect(sectionOf(text, "## Team")).toEqual(["t; you are the architect", "Threads: none bound"]);
    expect(sectionOf(text, "## Pacing")).toEqual(["unknown (no readable usage cache at /nowhere)"]);
    expect(sectionOf(text, "## Skill")).toEqual(["Load /ob-architect."]);
  });

  test("a maximal fixture stays within 150 lines, and every capped list ends with +N more", () => {
    const text = renderRoleBrief(maximalFacts());
    expect(text.split("\n").length).toBeLessThanOrEqual(150);
    const ends = (s: string, more: string, count: number) => {
      const body = sectionOf(text, s);
      expect(body).toHaveLength(count + 1);
      expect(body[body.length - 1]).toBe(more);
    };
    ends("## Rows in flight", "+15 more", 10);
    ends("## PRs to gate", "+8 more", 10);
    ends("## Unread inbox", "+20 more", 10);
    ends("## Open asks for the owner", "+2 more", 10);
    ends("## Next three", "+37 more", 3);
    const team = sectionOf(text, "## Team");
    expect(team[team.length - 1]).toBe("+4 more");

    const inbox = sectionOf(text, "## Unread inbox")[0]!;
    expect(inbox.slice("#1 from owner (message): ".length)).toHaveLength(160);
    expect(sectionOf(text, "## Note from the last run")).toHaveLength(40);
  });
});

describe("readPacing (fixed now)", () => {
  const now = new Date("2026-11-19T12:00:00.000Z");
  /** A cache whose seven-day window has `gonePercent` of the week gone at `now`. */
  function cache(name: string, usedPercent: number, gonePercent: number, checkedAt: string): string {
    const mins = 10080;
    const resetsAt = new Date(now.getTime() + ((100 - gonePercent) / 100) * mins * 60_000).toISOString();
    const file = join(scratch, name);
    writeFileSync(file, JSON.stringify({ checkedAt, usageLimits: { windows: [{ id: "seven_day", usedPercent, resetsAt, windowDurationMins: mins }] } }));
    return file;
  }

  test("44% used at 22% of the week gone reads ahead", () => {
    const p = readPacing(cache("ahead.json", 44, 22, "2026-11-19T11:50:00.000Z"), now);
    expect(p).toMatchObject({ known: true, used_percent: 44, ahead: true });

    const resets = Date.parse(JSON.parse(readFileSync(join(scratch, "ahead.json"), "utf8")).usageLimits.windows[0].resetsAt);
    if (p.known) expect(p.elapsed_percent).toBe(weekdayElapsedPercent(new Date(resets - 10080 * 60_000), new Date(resets), now));
  });

  test("30% used at 22% of the week gone is not ahead", () => {
    expect(readPacing(cache("behind.json", 30, 22, "2026-11-19T11:50:00.000Z"), now)).toMatchObject({ known: true, used_percent: 30, ahead: false });
  });

  test("a checkedAt two hours old reads unknown", () => {
    const p = readPacing(cache("stale.json", 44, 22, "2026-11-19T10:00:00.000Z"), now);
    expect(p.known).toBe(false);
    expect(renderRoleBrief({ ...emptyFacts(), pacing: p }).split("\n")).toContain("unknown (the usage cache was last checked 120 minutes ago)");
  });

  test("a missing cache reads unknown", () => {
    expect(readPacing(join(scratch, "absent.json"), now)).toMatchObject({ known: false });
  });

  test("OS-129: reads gemini-weekly for Antigravity, prefers usageLimits.checkedAt with top-level fallback, and treats missing window as unknown", async () => {
    const { mkdirSync } = await import("node:fs");
    const savedModels = process.env.OB_MODELS_FILE;
    const savedCache = process.env.OB_USAGE_T3_CACHE;
    const savedHome = process.env.HOME;
    const dir = mkdtempSync(join(tmpdir(), "ob-role-brief-os129-"));
    try {
      const modelsPath = join(dir, "models.jsonc");
      writeFileSync(
        modelsPath,
        JSON.stringify({ active: "antigravity", profiles: { antigravity: { builder: { complex: "antigravity:gemini-4-neon" } } } }),
      );
      process.env.OB_MODELS_FILE = modelsPath;

      const mins = 10080;
      const resetsAt = new Date(now.getTime() + ((100 - 20) / 100) * mins * 60_000).toISOString();
      const agFile = join(dir, "antigravity.json");

      writeFileSync(
        agFile,
        JSON.stringify({
          checkedAt: "2026-11-19T09:00:00.000Z",
          usageLimits: {
            checkedAt: "2026-11-19T11:50:00.000Z",
            windows: [
              { id: "gemini-5h", usedPercent: 90, resetsAt, windowDurationMins: 300 },
              { id: "gemini-weekly", usedPercent: 45, resetsAt, windowDurationMins: mins },
            ],
          },
        }),
      );
      expect(readPacing(agFile, now)).toMatchObject({ known: true, used_percent: 45, ahead: true });


      const onlyClaude = join(dir, "only-claude.json");
      writeFileSync(
        onlyClaude,
        JSON.stringify({
          usageLimits: {
            checkedAt: "2026-11-19T11:50:00.000Z",
            windows: [{ id: "seven_day", usedPercent: 45, resetsAt, windowDurationMins: mins }],
          },
        }),
      );
      expect(readPacing(onlyClaude, now)).toMatchObject({ known: false, reason: `no gemini-weekly window in ${onlyClaude}` });


      delete process.env.OB_USAGE_T3_CACHE;
      process.env.HOME = dir;
      const caches = join(dir, ".t3", "caches");
      mkdirSync(caches, { recursive: true });
      const liveNow = Date.now();
      const liveResets = new Date(liveNow + 5 * 86_400_000).toISOString();
      writeFileSync(
        join(caches, "antigravity.json"),
        JSON.stringify({
          usageLimits: {
            checkedAt: new Date(liveNow - 60_000).toISOString(),
            windows: [{ id: "gemini-weekly", usedPercent: 37, resetsAt: liveResets, windowDurationMins: 10080 }],
          },
        }),
      );
      writeFileSync(
        join(caches, "claudeAgent.json"),
        JSON.stringify({
          usageLimits: {
            checkedAt: new Date(liveNow - 60_000).toISOString(),
            windows: [{ id: "seven_day", usedPercent: 88, resetsAt: liveResets, windowDurationMins: 10080 }],
          },
        }),
      );
      const h = await local();
      const out = await brief(h, ["--peek"]);
      expect(sectionOf(out, "## Pacing")[0]).toContain("37% used");
    } finally {
      if (savedModels === undefined) delete process.env.OB_MODELS_FILE;
      else process.env.OB_MODELS_FILE = savedModels;
      if (savedCache === undefined) delete process.env.OB_USAGE_T3_CACHE;
      else process.env.OB_USAGE_T3_CACHE = savedCache;
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});



interface Harness {
  run(args: string[]): Promise<CliResult>;
  store: Store;
}

/** Team `t` with project `acme` in it, one queued item there, and an ended architect run. */
async function seed(h: Harness): Promise<void> {
  expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
  await registerTestProject(h.store, { name: "acme", kind: "side", team: "t" });
  await createItem(h.store, { type: "task", title: "the next thing", projectId: "acme" });
  const { run } = await markRoleRun(h.store, { team: "t", role: "architect", t3Host: "http://t3.test" });
  await updateRoleRun(h.store, "t", run.id, { end_reason: "manual" });
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = { run: (args) => runCli(dbPath, args), store: sqliteStoreFor(db) };
  await seed(h);
  return h;
}

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

async function withApi(fn: (h: Harness) => Promise<void>): Promise<void> {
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
  const deps = { api: { base: BASE, token: TOKEN, transport } };
  const h: Harness = { run: (args) => runCli(freshDbPath(), args, deps), store };
  try {
    await seed(h);
    await fn(h);
  } finally {
    await store.close?.();
  }
}

async function runs(store: Store): Promise<RoleRun[]> {
  const t = store.t.roleRun;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleRun[];
}

function noteFile(name: string, body: string): string {
  const file = join(scratch, name);
  writeFileSync(file, body);
  return file;
}

async function brief(h: Harness, extra: string[] = []): Promise<string> {
  const res = await h.run(["role", "brief", "t", "architect", ...extra]);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
  return res.out;
}

const CASES: Array<[string, (h: Harness) => Promise<void>]> = [
  [
    "a note of 41 lines, or of 4001 characters, exits 2 naming the count and the limit, and stores nothing",
    async (h) => {
      const lines = noteFile("41.md", Array.from({ length: 41 }, (_, i) => `line ${i + 1}`).join("\n"));
      const long = await h.run(["role", "note", "t", "architect", "--body-file", lines]);
      expect(long.code).toBe(2);
      expect(long.err).toContain("the note is 41 lines and");
      expect(long.err).toContain("the limit is 40 lines and 4000 characters");
      const chars = noteFile("4001.md", "z".repeat(4001));
      const wide = await h.run(["role", "note", "t", "architect", "--body-file", chars]);
      expect(wide.code).toBe(2);
      expect(wide.err).toContain("the note is 1 lines and 4001 characters; the limit is 40 lines and 4000 characters");
      expect((await runs(h.store)).map((r) => r.successor_note)).toEqual([null]);
    },
  ],
  [
    "a brief prints the nine sections in order with the note once; a second prints none; --peek leaves it waiting",
    async (h) => {
      await sendRoleMessage(h.store, { team: "t", role: "architect", from: "owner", kind: "message", body: "look at PS-1\nmore" });
      await registerAgent(h.store, { id: "sentinel-t", worktree: "/r", status: "needs-human", note: "merge it?", launcher: "t3", sessionId: "s-thread", ttlS: 900 });
      const stored = await h.run(["role", "note", "t", "architect", "--body-file", noteFile("note.md", "keep the gate green\nwatch PS-9\n")]);
      expect(stored.code).toBe(0);
      expect(stored.out).toContain("t architect: note stored on run 1 (2 lines)");

      const peeked = await brief(h, ["--peek"]);
      expect(sectionOf(peeked, "## Note from the last run")).toEqual(["keep the gate green", "watch PS-9"]);
      expect((await runs(h.store))[0]!.note_shown_at).toBeNull();

      expect((await roleBriefStoreFacts(h.store, "t", "architect")).note?.body).toMatch(/^keep the gate green\nwatch PS-9\n?$/);
      expect((await runs(h.store))[0]!.note_shown_at).toBeNull();

      const first = await brief(h);
      const at = SECTIONS.map((s) => first.split("\n").indexOf(s));
      expect(at.every((i) => i > 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(sectionOf(first, "## Team")).toEqual(["t; you are the architect", "Threads: sentinel s-thread", "Project acme: beta (not set)"]);
      expect(sectionOf(first, "## Unread inbox")).toEqual([expect.stringMatching(/^#\d+ from owner \(message\): look at PS-1$/)]);
      expect(sectionOf(first, "## Open asks for the owner")).toEqual(["sentinel-t: merge it?"]);
      expect(sectionOf(first, "## Next three")).toEqual([expect.stringMatching(/^\S+ \S+: the next thing$/)]);
      expect(sectionOf(first, "## Skill")).toEqual(["Load /ob-architect."]);
      expect(sectionOf(first, "## Note from the last run")).toEqual(["keep the gate green", "watch PS-9"]);
      expect((await runs(h.store))[0]!.note_shown_at).not.toBeNull();

      const second = await brief(h);
      expect(sectionOf(second, "## Note from the last run")).toEqual(["none"]);
    },
  ],
  [
    "OS-213: the open day-focus item and the team's tickets tagged with its user's focus are in the brief; with none open, no section",
    async (h) => {
      expect((await brief(h, ["--peek"])).split("\n")).not.toContain("## Today's focus");
      await registerTestProject(h.store, { name: "elsewhere", kind: "side" });
      const old = await createItem(h.store, { type: "task", title: "Focus for 2026-11-25: yesterday", projectId: "elsewhere", tags: ["day-focus:jacobus"] });
      expect((await h.run(["close", old])).code).toBe(0);
      expect((await brief(h, ["--peek"])).split("\n")).not.toContain("## Today's focus");
      await createItem(h.store, {
        type: "task",
        title: "Focus for 2026-11-26: the dashboard",
        body: "Jacobus, 2026-11-26: the dashboard.\nTickets tagged this morning: a few.",
        projectId: "elsewhere",
        tags: ["day-focus:jacobus"],
      });
      await createItem(h.store, { type: "task", title: "dashboard row", projectId: "acme", tags: ["focus:jacobus"] });
      await createItem(h.store, { type: "task", title: "someone else's", projectId: "elsewhere", tags: ["focus:jacobus"] });
      await createItem(h.store, { type: "task", title: "another user's", projectId: "acme", tags: ["focus:someone"] });
      const text = await brief(h, ["--peek"]);
      const focus = sectionOf(text, "## Today's focus");
      expect(focus[0]).toMatch(/: Focus for 2026-11-26: the dashboard$/);
      expect(focus.slice(1)).toEqual([
        "Jacobus, 2026-11-26: the dashboard.",
        "Tickets tagged this morning: a few.",
        "Your team's tickets in it (tagged focus:jacobus):",
        expect.stringMatching(/^\S+ \S+: dashboard row$/),
        "1 more in other teams' projects",
      ]);
      const lines = text.split("\n");
      expect(lines.indexOf("## Team")).toBeLessThan(lines.indexOf("## Today's focus"));
      expect(lines.indexOf("## Today's focus")).toBeLessThan(lines.indexOf("## Pacing"));
    },
  ],
  [
    "an open prior-day focus still shows checked work in the brief and project next after midnight",
    async (h) => {
      await registerTestProject(h.store, { name: "elsewhere", kind: "side" });
      const focusTag = "day-focus:planner";
      const ticketTag = "focus:planner";
      const overnightTitle = "Focus for 2026-11-25: finish the export";
      const replacementTitle = "Focus for 2026-11-26: review the imports";
      const workTitle = "finish the export";
      try {
        setSystemTime(new Date("2026-11-25T12:00:00.000Z"));
        const old = await createItem(h.store, {
          type: "task", title: overnightTitle, projectId: "elsewhere", tags: [focusTag],
        });
        const work = await createItem(h.store, {
          type: "task",
          title: workTitle,
          body: "Finish the export.\n\n## Drilled\n- The last page is missing.\n\n## Done when\n- The export includes the last page.",
          projectId: "acme",
          tags: [ticketTag],
        });
        setSystemTime(new Date("2026-11-26T02:00:00.000Z"));
        const sheet = JSON.stringify({
          does: "Includes the last page in the export.",
          files: ["src/export.ts"],
          questions: [],
          scores: { problem: 2, scope: 2, done: 2, design: 2, proof: 2, unknowns: 2, size: 2 },
        });
        const check = await h.run(["spinoff", "check", work, "--architect", sheet, "--reviewer", sheet]);
        expect(check.code).toBe(0);
        expect(check.out).toContain("go:");

        const text = await brief(h, ["--peek"]);
        const focus = sectionOf(text, "## Today's focus");
        expect(focus[0]).toEndWith(overnightTitle);
        expect(focus).toContain(`Your team's tickets in it (tagged ${ticketTag}):`);
        expect(focus).toContainEqual(expect.stringMatching(/: finish the export$/));
        expect(sectionOf(text, "## Next three")).toContainEqual(expect.stringMatching(/: finish the export$/));
        const next = await h.run(["next", "--project", "acme", "--json"]);
        expect(next.code).toBe(0);
        expect(JSON.parse(next.out)).toContainEqual(expect.objectContaining({ id: work }));

        expect((await h.run(["night", "start"])).code).toBe(0);
        const lockedNext = await h.run(["next", "--project", "acme"]);
        expect(lockedNext.code).toBe(0);
        expect(lockedNext.out).toStartWith("Good night is on");
        expect(lockedNext.out).toContain(workTitle);
        const launch = await h.run(["spinoff", work]);
        expect(launch.code).toBe(1);
        expect(launch.err).toContain("ob spinoff is off for the night");
        expect((await h.run(["night", "end", "--urgent", "resume the test queue", "--project", "acme"])).code).toBe(0);

        await createItem(h.store, {
          type: "task", title: replacementTitle, projectId: "elsewhere", tags: [focusTag],
        });
        expect((await h.run(["untag", work, ticketTag])).code).toBe(0);
        const replacement = sectionOf(await brief(h, ["--peek"]), "## Today's focus");
        expect(replacement[0]).toEndWith(replacementTitle);
        expect(replacement.at(-1)).toBe("none");
        expect((await h.run(["close", old])).code).toBe(0);
      } finally {
        setSystemTime();
      }
    },
  ],
  [
    "a second note on the same run replaces the first and waits to be shown again",
    async (h) => {
      expect((await h.run(["role", "note", "t", "architect", "--body", "first"])).code).toBe(0);
      expect(sectionOf(await brief(h), "## Note from the last run")).toEqual(["first"]);
      expect((await h.run(["role", "note", "t", "architect", "--body", "second"])).code).toBe(0);
      const [run] = await runs(h.store);
      expect(run).toMatchObject({ successor_note: "second", note_shown_at: null });
      expect(sectionOf(await brief(h), "## Note from the last run")).toEqual(["second"]);
    },
  ],
  [
    "a role with no run refuses the note by name",
    async (h) => {
      const res = await h.run(["role", "note", "t", "muse", "--body", "hello"]);
      expect(res.code).toBe(1);
      expect(res.err).toContain("t muse has no run to leave a note on");
    },
  ],
  [
    "a planned step survives its run's end and shows before Next three in the next brief until it is closed",
    async (h) => {
      const { run } = await markRoleRun(h.store, { team: "t", role: "architect", t3Host: "http://t3.test" });
      const added = await h.run(["role", "next", "t", "architect", "add", "rebase the open branches", "--ticket", "APP-12", "-q"]);
      expect(added.code).toBe(0);
      const id = Number(added.out.trim());
      await markRoleStepSent(h.store, "t", "architect", id, run.id);
      await updateRoleRun(h.store, "t", run.id, { end_reason: "idle" });
      const text = await brief(h, ["--peek"]);
      expect(sectionOf(text, "## Planned next steps")).toEqual([`#${id} rebase the open branches [APP-12] (sent to runs ${run.id})`]);
      const lines = text.split("\n");
      expect(lines.indexOf("## Planned next steps")).toBeLessThan(lines.indexOf("## Next three"));

      expect(sectionOf(await brief(h), "## Planned next steps")).toHaveLength(1);
      expect(sectionOf(await brief(h), "## Planned next steps")).toHaveLength(1);
      expect((await h.run(["role", "next", "t", "architect", "done", String(id)])).code).toBe(0);
      expect((await brief(h, ["--peek"])).split("\n")).not.toContain("## Planned next steps");
    },
  ],
];

describe("ob role note and ob role brief, locally (SQLite)", () => {
  for (const [name, fn] of CASES) test(name, async () => fn(await local()));
});

describe("ob role note and ob role brief, over the API (Postgres)", () => {
  for (const [name, fn] of CASES) test(name, async () => withApi(fn), 60_000);
});
