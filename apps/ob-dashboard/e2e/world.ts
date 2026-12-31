// OS-146: the one place the e2e run's port, temp store and models file are named. Read by playwright.config.ts,
// by e2e/serve.ts (which builds this world and serves the built app on it) and by the specs (which reseed it and
// run the CLI against it). Node-safe: no bun imports, since Playwright's runner loads it too.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const port = process.env.OB_DASHBOARD_E2E_PORT ?? "5197";
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
  throw new Error("OB_DASHBOARD_E2E_PORT must be a whole number from 1024 to 65535");
}
export const PORT = Number(port);
export const UNCONFIGURED_PORT = PORT === 65535 ? PORT - 1 : PORT + 1;
export const UNCONFIGURED_URL = `http://127.0.0.1:${UNCONFIGURED_PORT}`;
export const BASE_URL = `http://127.0.0.1:${PORT}`;

/** Wiped and rebuilt by e2e/serve.ts on every run, so a run never reads a stale store. */
export const E2E_DIR = join(process.env.TMPDIR || tmpdir(), `ob-dashboard-e2e-${PORT}`);
export const DB_PATH = join(E2E_DIR, "ob.sqlite");
/** This host's models file: the server's own copy, read to show what it overrides. */
export const MODELS_FILE = join(E2E_DIR, "config", "models.jsonc");
/** The reseed script the specs run with `bun` before each test (e2e/seed.ts), as an absolute path. */
export const SEED_SCRIPT = fileURLToPath(new URL("./seed.ts", import.meta.url));

/** The server's model_routes every test starts from: `claude` active with a scheduled job, and `alt`. */
export const SEED_ROUTES = {
  active: "claude",
  profiles: {
    claude: {
      routes: {
        "builder.complex": { chain: ["claudeAgent:claude-opus-5-5"], effort: "high" },
        "job.nightly": { chain: ["claude-sonnet-5-5"] },
      },
      review: {
        readers: { neon: { model: "antigravity:gemini-4-neon" }, opus: { model: "claude-opus-5-5" } },
        tiers: { simple: ["opus"], medium: ["neon", "opus"], complex: ["neon", "opus"] },
      },
    },
    alt: { routes: { "builder.simple": { chain: ["claudeAgent:claude-haiku-5-5"] } } },
  },
};

/** OS-240: the T3 favourite models `ob models sync-favorites` stored, the Models page's dropdown options. */
export const SEED_FAVOURITES = ["claudeAgent:claude-opus-5-5", "claudeAgent:claude-sonnet-5-5", "claudeAgent:claude-haiku-5-5", "antigravity:gemini-4-neon"];

/** When the seeded favourites were synced: a fixed time, so the page's "synced" stamp is the same every run. */
export const SEED_FAVOURITES_AT = "2026-11-24T08:30:12.000Z";

/** OS-24: the home page's world. A builder parked on a human for REVIEW_REF, and two items ranked into Today. */
export const REVIEW_REF = "OS-1";
export const REVIEW_TITLE = "Wire the home page";
export const REVIEW_NOTE = "is the empty-state wording right?";
export const FOCUS_TITLES = ["Ship the header nav", "Fix the drawer save"] as const;

/**
 * OS-25: the Queue page's world. QUEUE_PROJECT's open items, band by band in the order the page and
 * `ob next --project` list them (queue_rank 1, 2, ... inside each band). critical, flake, low and none are empty.
 */
export const QUEUE_PROJECT = "omnislash";
export const QUEUE_SEED = [
  { title: "Fix the login loop", priority: 1, tags: ["auth"] },
  { title: "Wire the queue page", priority: 2, tags: ["ui"] },
  { title: "Band headings", priority: 2, tags: [] },
  { title: "Row priority select", priority: 2, tags: [] },
  { title: "Phone drag check", priority: 3, tags: [] },
  { title: "Empty band copy", priority: 3, tags: [] },
] as const;

/**
 * OS-185: the group both pages open on. GROUP_TEAM holds QUEUE_PROJECT, TIMELINE_PROJECT and SIBLING_PROJECT, whose
 * one open item (high, opened inside the timeline's week) shows in the group's queue and timeline beside theirs.
 */
export const GROUP_TEAM = { name: "slash", icon: "⚔️", display_name: "Slash" } as const;
export const GROUP_LABEL = "⚔️ Slash";
export const SIBLING_PROJECT = "taskslash";
export const SIBLING_TITLE = "Sibling project task";
export const SIBLING_OPENED = "2026-11-14T10:00:00.000Z";

/**
 * OS-27: the Timeline page's world, in its own project so the Queue page never sees it, over one fixed week
 * (the spec opens the page with this from and to, so the world never drifts out of the range).
 * - CLOSED_FROM_BLOCKED opens on the 9th, is blocked on the 10th and goes from blocked to done on the 12th: one
 *   Closed line "done after 3.0 d · after 2.0 d blocked", and no Unblocked line.
 * - BUILT has two spinoff rows: row 9001 lands at 12:00 on the 11th with a PR ("built, row 9001, 4 h" and
 *   "merged, PR #42"); row 9002 is still building ("row 9002, building").
 * - DECISION is a decision accepted an hour after it opened: it counts in Closed but not in the task-only median,
 *   which is 3.0 d (with it, the median would be 1.5 d).
 * - BUSY takes BUSY_MOVES status moves early on the 9th, so the feed passes one 200 line page.
 * Opened 4, Closed 2, Net +2.
 */
export const TIMELINE_PROJECT = "timeline-lab";
export const TIMELINE_FROM = "2026-11-09";
export const TIMELINE_TO = "2026-11-15";
export const TIMELINE_TITLES = {
  closedFromBlocked: "Timeline: closed from blocked",
  built: "Timeline: built in two rows",
  decision: "Timeline: a decision",
  busy: "Timeline: a busy ticket",
} as const;
export const TIMELINE_PR = "https://github.com/example/omnislash/pull/42";
export const BUSY_MOVES = 200;

/**
 * OS-165: the Machine page's world, in its own project. Three open tickets with one spinoff row each, at fixed ids:
 * MACHINE_ROWS.queued is `pending` (the spec claims it from the CLI and watches the dot move to launching),
 * MACHINE_ROWS.handed is handed off, and MACHINE_ROWS.failed is `failed` (the spec closes its ticket from the CLI).
 */
export const MACHINE_PROJECT = "machine-lab";
export const MACHINE_ROWS = {
  queued: { id: 9101, title: "Machine: a queued ticket", status: "pending" },
  handed: { id: 9102, title: "Machine: handed to the architect", status: "ready-for-gate" },
  failed: { id: 9103, title: "Machine: a failed launch", status: "failed" },
} as const;

/** OS-241: MACHINE_PROJECT's open tickets with no row: one waiting on the owner's planning call, one still being drilled. */
export const MACHINE_PLANNING = {
  owner: { title: "Machine: a planning call for the owner", tags: ["needs-owner"], body: "Need stated." },
  drilled: { title: "Machine: still being drilled", tags: [], body: "Need stated.\n\n## Drilled\n- cause read in the code" },
  backlog: { title: "Machine: not drilled yet", tags: [], body: "Need stated." },
} as const;

/** This host's file: no `active` (the server's stands), and one route it overrides in `claude`. */
export const MODELS_FILE_TEXT = `// e2e: this host's override
{ "profiles": { "claude": { "routes": { "sweep.first": { "chain": ["local-sweeper"] } } } } }
`;

/**
 * OS-312: the Schedules page's world, two command jobs (a command needs no team or role on the store), created at
 * SCHEDULE_AT. FAILING has failed its last two runs, the newest with an output tail, so it shows the streak;
 * HEALTHY succeeded once. `bun e2e/seed.ts schedules empty` deletes every job instead.
 */
export const SCHEDULE_AT = "2026-11-24T08:00:00.000Z";
export const SCHEDULES = {
  failing: { name: "db-copy", schedule_kind: "interval", schedule_expr: "1h", target_kind: "command", command: "ob backup run", host: "desk", respect_good_night: false },
  healthy: { name: "morning-sync", schedule_kind: "cron", schedule_expr: "0 9 * * 1-5", target_kind: "command", command: "ob sync" },
} as const;
// OS-315: an indented line, and one far over 72 characters, so the page has to keep both as they are.
export const SCHEDULE_FAILED_TAIL = "copying 3 files to /mnt/backup/omnislash/daily/2026-11-24 from /home/jacobus/.local/share/ob\n    db.sqlite\nwrite failed: disk full";

/** A CLI process on this world's store: SQLite at DB_PATH, this models file, and never the API. */
export function cliEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "OMNISLASH_API") env[k] = v;
  return {
    ...env,
    OMNISLASH_STORE: "sqlite",
    OMNISLASH_DB: DB_PATH,
    OMNISLASH_MASTER_KEY_FILE: join(E2E_DIR, "master-key"),
    OB_MODELS_FILE: MODELS_FILE,
    // No API base file, so the CLI uses its own store, as a client machine would not.
    OMNISLASH_API_URL_FILE: join(E2E_DIR, "no-api-url"),
    OMNISLASH_DISABLE_FRONTIER: "1",
  };
}

export const countersPath = "/__fixture/workspace";
export const incidentBody = "Disposable incident details";
export function emptyCounters() {
  return { shared: 0, test: 0, live: 0, writes: 0, sockets: 0, activeSockets: 0, host: 0, incidents: 0, groups: 0, posts: 0,
    functions: 0, references: 0, snapshots: 0, trackers: 0, sidecar: 0, tables: [] as string[] };
}
