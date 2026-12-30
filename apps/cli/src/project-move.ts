// Moves whole projects from one Postgres tracker to another, as files a person can read and check.
//
// The steps run on two machines. On the source: every project to move is set to `moving` (the API then
// refuses writes to it), `export` writes one JSON file per table plus a manifest, and after the target has
// taken it, `archive` copies the manifest's rows into the `archive_*` tables and deletes them from the live
// ones. On the target: `import` loads the files in one transaction and `verify` re-reads them. `verify`
// runs on either side: it re-reads the manifest's rows by key and compares a row count and a sha256 per table.
//
// What moves with a project: its items with their detail, ref, tag and link rows, the events about them, its
// ref counter; the build rows, trials, agents and leases whose ticket is one of its items; the tournaments,
// PR comments, CI notices and deploys of its repo; and its team with the team's runs, messages, handoffs and
// scheduled jobs, when every project of that team moves. A link to an item that stays is dropped and named.
// Project secrets never move: the export refuses while a project still holds one.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { inArray, sql, type SQL } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { canonicalRow, RowHash } from "./pgexport.ts";
import { parseRemote } from "./project.ts";
import type { ProjectScope } from "./project-scope.ts";
import { TEAM_ROLES, teamRoleAgentId } from "./team.ts";
import { ticketItemIdFor } from "../../../platform/cli-coord/src/spinoff-item.ts";
import { agentInScope, leaseInScope, refInScope, spinoffRowInScope } from "./api/scope-filter.ts";

type Value = string | number | null;
type Row = Record<string, Value>;
type Run = (query: SQL) => Promise<Row[]>;

/** Every table a move writes, parents before children: the order import inserts in and archive deletes against. */
export const MOVED_TABLES = [
  "project_group",
  "project",
  "item",
  "task_detail",
  "linear_ref",
  "roadmap_detail",
  "decision_detail",
  "learning_detail",
  "planning_detail",
  "item_ref",
  "tag",
  "item_tag",
  "item_link",
  "event",
  "ref_counter",
  "spinoff",
  "spinoff_trial",
  "spinoff_trial_pair",
  "agent",
  "lease",
  "tournament",
  "tournament_candidate",
  "tournament_match",
  "tournament_call",
  "pr_comment",
  "ci_main_notice",
  "deploy",
  "team_handoff",
  "role_run",
  "role_message",
  "role_step",
  "scheduled_job",
  "scheduled_job_run",
] as const;
type MovedTable = (typeof MOVED_TABLES)[number];

const DETAIL_TABLES = ["task_detail", "linear_ref", "roadmap_detail", "decision_detail", "learning_detail", "planning_detail", "item_ref"] as const;
const TEAM_TABLES = ["team_handoff", "role_run", "role_message", "role_step", "scheduled_job"] as const;

/**
 * The key a row is matched by on both servers. A tag is matched by its name, because the target may already
 * hold the same tag under another id, and an item's tag by the item and that name.
 */
const KEYS: Partial<Record<MovedTable, string[]>> = {
  project_group: ["name"],
  task_detail: ["item_id"],
  linear_ref: ["item_id"],
  roadmap_detail: ["item_id"],
  decision_detail: ["item_id"],
  planning_detail: ["item_id"],
  learning_detail: ["item_id"],
  item_ref: ["ref"],
  tag: ["name"],
  item_tag: ["item_id", "tag_name"],
  item_link: ["from_item", "to_item", "rel_type"],
  ref_counter: ["key"],
  lease: ["resource"],
  ci_main_notice: ["run_id"],
  deploy: ["target"],
};
const keyColumns = (table: MovedTable): string[] => KEYS[table] ?? ["id"];

/** A row stays when it references a parent; the parent then stays too, so no live row loses what it points at. */
const PARENTS: [child: MovedTable, column: string, parent: MovedTable][] = [
  ["item", "project_id", "project"],
  ...DETAIL_TABLES.map((t) => [t, "item_id", "item"] as [MovedTable, string, MovedTable]),
  ["item_tag", "item_id", "item"],
  ["item_link", "from_item", "item"],
  ["item_link", "to_item", "item"],
  ["event", "item_id", "item"],
  ["project", "group_name", "project_group"],
  ...TEAM_TABLES.map((t) => [t, "team", "project_group"] as [MovedTable, string, MovedTable]),
  ["scheduled_job_run", "job_id", "scheduled_job"],
  ["tournament_candidate", "tournament_id", "tournament"],
  ["tournament_match", "tournament_id", "tournament"],
  ["tournament_call", "match_id", "tournament_match"],
  ["spinoff_trial_pair", "trial_id", "spinoff_trial"],
];

/** A build row in one of these states is still running somewhere, so its project cannot move yet. */
const RUNNING_STATES = new Set(["pending", "launching", "launched"]);

interface ManifestTable {
  /** The columns of the table file, in order. */
  columns: string[];
  /** The key columns, and every exported row's key (each value as text). */
  key: string[];
  keys: string[][];
  /** The columns the hash covers: every column but a project's status, which the move itself changes. */
  hashColumns: string[];
  rows: number;
  sha256: string;
}

interface Manifest {
  version: 1;
  exported_at: string;
  projects: { id: string; name: string; key: string | null }[];
  tables: Record<string, ManifestTable>;
  /** Links between a moved item and one that stays: not exported, archived with the moved end. */
  dropped: { item_link: Row[] };
  /** The item each build row with no item recorded was exported for, by build row id. Older manifests have none. */
  build_items?: Record<string, string>;
}

export interface StepResult {
  ok: boolean;
  report: string;
}

// --- the database seam ---------------------------------------------------------------------------------

function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function jsonParam(value: unknown): SQL {
  return sql`${JSON.stringify(value)}::text::jsonb`;
}

/** `column IN (values)`, compared as text so one form fits integer and text columns. */
function inList(column: string, values: readonly Value[]): SQL {
  return sql`${sql.raw(ident(column))}::text IN (SELECT jsonb_array_elements_text(${jsonParam(values.map(String))}))`;
}

/** The SQL for a row's key, as a jsonb array of text: the form the manifest stores keys in. */
function keyExpr(table: MovedTable): string {
  if (table === "item_tag") return `jsonb_build_array(item_tag.item_id::text, (SELECT tg.name FROM tag tg WHERE tg.id = item_tag.tag_id))`;
  return `jsonb_build_array(${keyColumns(table).map((c) => `${ident(table)}.${ident(c)}::text`).join(", ")})`;
}

function byKeys(table: MovedTable, keys: string[][]): SQL {
  return sql`${sql.raw(keyExpr(table))} IN (SELECT jsonb_array_elements(${jsonParam(keys)}))`;
}

/** What the hash reads for each column: a tag's name stands in for an item tag's tag id. */
function hashSelect(table: MovedTable, hashColumns: string[]): string {
  return hashColumns
    .map((c) => (table === "item_tag" && c === "tag_name" ? `(SELECT tg.name FROM tag tg WHERE tg.id = item_tag.tag_id) AS tag_name` : `${ident(table)}.${ident(c)}`))
    .join(", ");
}

function runner(tx: unknown): Run {
  return async (query) => (await (tx as { execute(q: SQL): Promise<unknown> }).execute(query)) as Row[];
}

/** A store whose queries run inside the open transaction, so the scope rules read the same snapshot. */
function storeIn(store: Store, tx: unknown): Store {
  const bound = { ...store, q: tx, txn: (_what: string, body: (s: Store) => Promise<unknown>) => body(bound as Store) };
  return bound as unknown as Store;
}

/**
 * One transaction with no call deadline: a move reads or writes every row of its projects at once, and a
 * deadline that fired mid-way would report a failure for a transaction still free to commit.
 */
async function inTransaction<T>(store: Store, readOnly: boolean, body: (run: Run, s: Store) => Promise<T>): Promise<T> {
  const q = store.q as unknown as { transaction(cb: (tx: unknown) => Promise<T>): Promise<T> };
  return q.transaction(async (tx) => {
    const run = runner(tx);
    await run(sql.raw(readOnly ? "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY" : "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"));
    return body(run, storeIn(store, tx));
  });
}

interface TableMeta {
  columns: string[];
  identity: string[];
}

/** The stored columns of each moved table (generated and search columns are rebuilt, never copied). */
async function describe(run: Run): Promise<Map<MovedTable, TableMeta>> {
  const rows = await run(sql`SELECT table_name, column_name, is_identity FROM information_schema.columns
    WHERE table_schema = current_schema() AND is_generated = 'NEVER' AND data_type <> 'tsvector'
      AND ${inList("table_name", [...MOVED_TABLES])}
    ORDER BY table_name, ordinal_position`);
  const meta = new Map<MovedTable, TableMeta>();
  for (const r of rows) {
    const table = String(r.table_name) as MovedTable;
    // The authority to count a held alert belongs only to this live store.
    if (table === "role_message" && r.column_name === "stale_occurrence") continue;
    const m = meta.get(table) ?? { columns: [], identity: [] };
    m.columns.push(String(r.column_name));
    if (r.is_identity === "YES") m.identity.push(String(r.column_name));
    meta.set(table, m);
  }
  for (const t of MOVED_TABLES) if (!meta.has(t)) throw new AppError(`this database has no ${t} table; migrate it first`);
  return meta;
}

function columnsOf(meta: Map<MovedTable, TableMeta>, table: MovedTable): string[] {
  return meta.get(table)!.columns;
}

async function readRows(run: Run, meta: Map<MovedTable, TableMeta>, table: MovedTable, where?: SQL): Promise<Row[]> {
  const cols = columnsOf(meta, table).map(ident).join(", ");
  const order = keyColumns(table).filter((c) => c !== "tag_name").map(ident).join(", ");
  return run(sql`SELECT ${sql.raw(cols)} FROM ${sql.raw(ident(table))} ${where ? sql`WHERE ${where}` : sql``} ORDER BY ${sql.raw(order)}`);
}

// --- which rows move -------------------------------------------------------------------------------------

interface Selection {
  projects: Row[];
  rows: Map<MovedTable, Row[]>;
  /** Links between a moved item and one that stays. */
  dropped: Row[];
  /** Why the move cannot go ahead, one line each. */
  refusals: string[];
  /** Rows that stay although they touch a moved project, and why. */
  notes: string[];
}

/** Whether a repo is one of these projects': a GitHub `owner/name` matching its remote, or a bare id, name or repo name. */
export function repoMatcher(projects: readonly { id?: unknown; name?: unknown; git_remote?: unknown }[]): (repo: Value | undefined) => boolean {
  const bare = new Set<string>();
  const full = new Set<string>();
  for (const p of projects) {
    for (const v of [p.id, p.name]) if (typeof v === "string" && v) bare.add(v.toLowerCase());
    const remote = typeof p.git_remote === "string" ? parseRemote(p.git_remote) : null;
    if (remote) {
      full.add(`${remote.org}/${remote.repo}`.toLowerCase());
      bare.add(remote.repo.toLowerCase());
    }
  }
  return (repo) => {
    if (typeof repo !== "string") return false;
    const r = repo.trim().toLowerCase();
    return r.includes("/") ? full.has(r) : bare.has(r);
  };
}

async function filterRows(rows: Row[], keep: (row: Row) => boolean | Promise<boolean>): Promise<Row[]> {
  const out: Row[] = [];
  for (const row of rows) if (await keep(row)) out.push(row);
  return out;
}

const ids = (rows: Row[], column = "id"): Value[] => rows.map((r) => r[column] ?? null).filter((v) => v !== null);

async function selectMove(run: Run, s: Store, meta: Map<MovedTable, TableMeta>, projectIds: string[]): Promise<Selection> {
  const refusals: string[] = [];
  const notes: string[] = [];
  const rows = new Map<MovedTable, Row[]>();
  const all = (table: MovedTable, where?: SQL) => readRows(run, meta, table, where);

  const allProjects = await all("project");
  const projects = allProjects.filter((p) => projectIds.includes(String(p.id)));
  for (const id of projectIds) if (!projects.some((p) => p.id === id)) refusals.push(`${id}: no such project (give project ids)`);
  rows.set("project", projects);
  const scope: ProjectScope = { ids: new Set(projectIds) };

  const items = await all("item", inList("project_id", projectIds));
  rows.set("item", items);
  const itemIds = ids(items);
  const moved = new Set(itemIds.map(String));
  for (const t of DETAIL_TABLES) rows.set(t, await all(t, inList("item_id", itemIds)));
  const itemTags = await all("item_tag", inList("item_id", itemIds));
  rows.set("item_tag", itemTags);
  rows.set("tag", await all("tag", inList("id", ids(itemTags, "tag_id"))));
  const links = await all("item_link", sql`(${inList("from_item", itemIds)} OR ${inList("to_item", itemIds)})`);
  rows.set("item_link", links.filter((l) => moved.has(String(l.from_item)) && moved.has(String(l.to_item))));
  const dropped = links.filter((l) => !(moved.has(String(l.from_item)) && moved.has(String(l.to_item))));
  rows.set("event", await all("event", inList("item_id", itemIds)));
  rows.set("ref_counter", await all("ref_counter", inList("key", ids(projects, "key"))));

  // A team moves when every one of its projects does; a team split across the two servers is refused.
  const teams: string[] = [];
  for (const team of new Set(projects.map((p) => p.group_name).filter((g): g is string => typeof g === "string" && g.length > 0))) {
    const staying = allProjects.filter((p) => p.group_name === team && !projectIds.includes(String(p.id))).map((p) => String(p.id));
    if (staying.length > 0) refusals.push(`team ${team} is split: ${staying.join(", ")} would stay; move every project of the team together`);
    else teams.push(team);
  }
  rows.set("project_group", await all("project_group", inList("name", teams)));
  for (const t of TEAM_TABLES) rows.set(t, await all(t, inList("team", teams)));
  rows.set("scheduled_job_run", await all("scheduled_job_run", inList("job_id", ids(rows.get("scheduled_job")!))));

  // Build rows, trials, agents and leases follow their ticket's item, by the same rules a scoped API token uses.
  const builds = await filterRows(await all("spinoff"), (r) =>
    spinoffRowInScope(s, scope, { ticket_ref: String(r.ticket_ref ?? ""), item_id: (r.item_id as string | null) ?? null }),
  );
  rows.set("spinoff", builds);
  const buildIds = new Set(ids(builds).map(String));
  const allPairs = await all("spinoff_trial_pair");
  let pairs = await filterRows(
    allPairs,
    async (r) => buildIds.has(String(r.row_a)) || buildIds.has(String(r.row_b)) || (await refInScope(s, scope, (r.ticket_ref as string | null) ?? null)),
  );
  const trials: Row[] = [];
  for (const trial of await all("spinoff_trial", inList("id", [...new Set(ids(pairs, "trial_id"))]))) {
    const total = allPairs.filter((p) => p.trial_id === trial.id).length;
    const mine = pairs.filter((p) => p.trial_id === trial.id).length;
    if (mine === total) trials.push(trial);
    else {
      notes.push(`trial ${trial.id} (${trial.name}) stays with its ${mine} pair(s) of the moved projects: ${total - mine} of its pairs are other projects'`);
      pairs = pairs.filter((p) => p.trial_id !== trial.id);
    }
  }
  rows.set("spinoff_trial", trials);
  rows.set("spinoff_trial_pair", pairs);
  const roleAgents = new Set(teams.flatMap((team) => TEAM_ROLES.map((role) => teamRoleAgentId(team, role))));
  const agents = await filterRows(await all("agent"), (r) =>
    roleAgents.has(String(r.id)) || agentInScope(s, scope, { id: String(r.id), ticket: (r.ticket as string | null) ?? null }),
  );
  rows.set("agent", agents);
  rows.set("lease", await filterRows(await all("lease"), (r) => leaseInScope(s, scope, String(r.resource))));

  // Repo-keyed rows follow the project's repo.
  const ofRepo = repoMatcher(projects);
  const tournaments = (await all("tournament")).filter((r) => ofRepo(r.repo));
  rows.set("tournament", tournaments);
  rows.set("tournament_candidate", await all("tournament_candidate", inList("tournament_id", ids(tournaments))));
  const matches = await all("tournament_match", inList("tournament_id", ids(tournaments)));
  rows.set("tournament_match", matches);
  rows.set("tournament_call", await all("tournament_call", inList("match_id", ids(matches))));
  rows.set("pr_comment", (await all("pr_comment")).filter((r) => ofRepo(r.repo)));
  rows.set("ci_main_notice", (await all("ci_main_notice")).filter((r) => ofRepo(r.repo)));
  rows.set("deploy", (await all("deploy")).filter((r) => ofRepo(r.target)));

  return { projects, rows, dropped, refusals, notes };
}

// --- hashing ----------------------------------------------------------------------------------------------

function hashColumnsFor(table: MovedTable, columns: string[]): string[] {
  if (table === "tag") return ["name"];
  if (table === "item_tag") return ["item_id", "tag_name"];
  if (table === "project") return columns.filter((c) => c !== "status");
  return columns;
}

function asValue(v: unknown): Value {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string") return v;
  return String(v);
}

function canonical(hashColumns: string[], row: Row): string {
  return canonicalRow(hashColumns, new Map(hashColumns.map((c) => [c, asValue(row[c])])));
}

/** A table file's rows in the form the hash reads: an item tag carries its tag's name. */
function hashRows(table: MovedTable, rows: Row[], tagNames: Map<string, string>): Row[] {
  if (table !== "item_tag") return rows;
  return rows.map((r) => ({ item_id: r.item_id ?? null, tag_name: tagNames.get(String(r.tag_id)) ?? null }));
}

function keyOf(key: string[], row: Row): string[] {
  return key.map((c) => String(row[c]));
}

function measure(hashColumns: string[], rows: Row[]): { rows: number; sha256: string } {
  const h = new RowHash();
  for (const r of rows) h.add(canonical(hashColumns, r));
  return { rows: h.count, sha256: h.hex() };
}

/** The manifest's rows as they are in this database now, by key. */
async function liveRows(run: Run, table: MovedTable, entry: ManifestTable): Promise<Row[]> {
  if (entry.keys.length === 0) return [];
  const key = entry.key.map((c) => (table === "item_tag" && c === "tag_name" ? `(SELECT tg.name FROM tag tg WHERE tg.id = item_tag.tag_id) AS tag_name` : `${ident(table)}.${ident(c)}::text AS ${ident(`key_${c}`)}`));
  const select = [...new Set([hashSelect(table, entry.hashColumns), ...key])].join(", ");
  return run(sql`SELECT ${sql.raw(select)} FROM ${sql.raw(ident(table))} WHERE ${byKeys(table, entry.keys)}`);
}

function liveKey(table: MovedTable, entry: ManifestTable, row: Row): string[] {
  return entry.key.map((c) => (table === "item_tag" && c === "tag_name" ? String(row.tag_name) : String(row[`key_${c}`])));
}

// --- files ------------------------------------------------------------------------------------------------

function tableFile(dir: string, table: string): string {
  return join(dir, `${table}.json`);
}

function writeRows(path: string, rows: Row[]): void {
  writeFileSync(path, rows.length === 0 ? "[]\n" : `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
}

function readManifest(path: string): Manifest {
  if (!existsSync(path)) throw new AppError(`no manifest at ${path}`);
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  if (manifest.version !== 1 || !manifest.tables) throw new AppError(`${path} is not a project-move manifest`);
  const mail = manifest.tables.role_message;
  if (mail && [...mail.columns, ...mail.hashColumns, ...mail.key].includes("stale_occurrence")) {
    throw new AppError("Cannot import private role_message.stale_occurrence");
  }
  return manifest;
}

function readTables(dir: string, manifest: Manifest): Map<MovedTable, Row[]> {
  const out = new Map<MovedTable, Row[]>();
  for (const table of MOVED_TABLES) {
    if (!manifest.tables[table]) throw new AppError(`the manifest has no entry for ${table}`);
    const path = tableFile(dir, table);
    if (!existsSync(path)) throw new AppError(`missing table file ${path}`);
    const rows = JSON.parse(readFileSync(path, "utf8")) as Row[];
    if (table === "role_message" && rows.some(row => Object.hasOwn(row, "stale_occurrence"))) {
      throw new AppError("Cannot import private role_message.stale_occurrence");
    }
    out.set(table, rows);
  }
  return out;
}

function tagNamesOf(tags: Row[]): Map<string, string> {
  return new Map(tags.map((t) => [String(t.id), String(t.name)]));
}

/** The files say what the manifest says, row for row, or nothing is loaded from them. */
function checkFiles(manifest: Manifest, files: Map<MovedTable, Row[]>): void {
  const tagNames = tagNamesOf(files.get("tag")!);
  const bad: string[] = [];
  for (const table of MOVED_TABLES) {
    const entry = manifest.tables[table]!;
    const m = measure(entry.hashColumns, hashRows(table, files.get(table)!, tagNames));
    if (m.rows !== entry.rows || m.sha256 !== entry.sha256) bad.push(`${table}: file has ${m.rows} rows ${m.sha256.slice(0, 12)}, manifest says ${entry.rows} ${entry.sha256.slice(0, 12)}`);
  }
  if (bad.length > 0) throw new AppError(["the table files do not match the manifest; nothing was loaded:", ...bad.map((b) => `  ${b}`)].join("\n"));
}

function table(header: string[], body: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
  return [line(header), ...body.map(line)];
}

function first20(keys: string[][], total = keys.length): string {
  const shown = keys.slice(0, 20).map((k) => k.join("/"));
  return total > 20 ? `${shown.join(", ")} and ${total - 20} more` : shown.join(", ");
}

function requirePostgres(store: Store): void {
  const kind = store.kind as string;
  if (kind === "postgres") return;
  if (kind === "api-client") throw new AppError("ob project-move reads and writes the database directly: run it on the server that holds it");
  throw new AppError(`ob project-move moves projects between Postgres servers; this tracker is ${kind}`);
}

// --- export -----------------------------------------------------------------------------------------------

export async function exportMove(store: Store, projectIds: string[], outDir: string, now: () => Date = () => new Date()): Promise<StepResult> {
  requirePostgres(store);
  if (projectIds.length === 0) throw new AppError("name at least one project to move");
  if (existsSync(join(outDir, "manifest.json"))) throw new AppError(`${outDir} already holds a manifest; export into an empty directory`);
  const { manifest, files, notes } = await inTransaction(store, true, async (run, s) => {
    const meta = await describe(run);
    const sel = await selectMove(run, s, meta, projectIds);
    const refusals = [...sel.refusals];
    for (const p of sel.projects) {
      if (p.status !== "moving") refusals.push(`${p.id} is ${p.status ?? "active"}, not moving: run ob project edit ${p.id} --status moving first`);
    }
    for (const build of sel.rows.get("spinoff")!) {
      if (!RUNNING_STATES.has(String(build.status))) continue;
      const owner = await ownerOf(s, sel.projects, build);
      refusals.push(`${owner}: the build for ${build.ticket_ref} (row ${build.id}) is ${build.status}; set the project active, let the build land, then set it moving again`);
    }
    refusals.push(...(await secretRefusals(run, projectIds)));
    if (refusals.length > 0) throw refused(outDir, "export", ["nothing was exported:", ...refusals]);

    const tagNames = tagNamesOf(sel.rows.get("tag")!);
    // A build row with no item recorded is bound by its ticket ref; record the item it names now, as the tracker may change.
    const buildItems: Record<string, string> = {};
    for (const build of sel.rows.get("spinoff")!) {
      if (build.item_id) continue;
      const item = await ticketItemIdFor(s, String(build.ticket_ref));
      if (item !== null) buildItems[String(build.id)] = item;
    }
    const tables: Record<string, ManifestTable> = {};
    for (const t of MOVED_TABLES) {
      const columns = columnsOf(meta, t);
      const hashColumns = hashColumnsFor(t, columns);
      const rows = hashRows(t, sel.rows.get(t)!, tagNames);
      tables[t] = { columns, key: keyColumns(t), keys: rows.map((r) => keyOf(keyColumns(t), r)), hashColumns, ...measure(hashColumns, rows) };
    }
    const manifest: Manifest = {
      version: 1,
      exported_at: now().toISOString(),
      projects: sel.projects.map((p) => ({ id: String(p.id), name: String(p.name), key: (p.key as string | null) ?? null })),
      tables,
      dropped: { item_link: sel.dropped },
      build_items: buildItems,
    };
    return { manifest, files: sel.rows, notes: sel.notes };
  });

  mkdirSync(outDir, { recursive: true });
  for (const t of MOVED_TABLES) writeRows(tableFile(outDir, t), files.get(t)!);
  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const lines = [
    `exported ${manifest.projects.map((p) => p.id).join(", ")} to ${outDir}`,
    "",
    ...table(
      ["table", "rows", "sha256"],
      MOVED_TABLES.map((t) => [t, String(manifest.tables[t]!.rows), manifest.tables[t]!.sha256.slice(0, 16)]),
    ),
    ...droppedLines(manifest),
    ...(notes.length > 0 ? ["", "staying:", ...notes.map((n) => `  ${n}`)] : []),
    ...STAYS_BEHIND,
  ];
  return finish(outDir, "export", { ok: true, report: lines.join("\n") });
}

function droppedLines(manifest: Manifest): string[] {
  const links = manifest.dropped.item_link;
  if (links.length === 0) return [];
  return ["", `dropped ${links.length} link(s) to items that stay:`, ...links.map((l) => `  item_link ${l.from_item} -> ${l.to_item} (${l.rel_type})`)];
}

/** The moved project a build row belongs to, for a refusal that names it. */
async function ownerOf(s: Store, projects: Row[], build: Row): Promise<string> {
  for (const p of projects) {
    const scope: ProjectScope = { ids: new Set([String(p.id)]) };
    if (await spinoffRowInScope(s, scope, { ticket_ref: String(build.ticket_ref ?? ""), item_id: (build.item_id as string | null) ?? null })) return String(p.id);
  }
  return String(projects[0]?.id ?? "?");
}

function finish(dir: string, step: string, result: StepResult): StepResult {
  writeFileSync(join(dir, `report-${step}.txt`), `${result.report}\n`);
  return result;
}

/** What no step moves: it stays on this server, live, after archive. */
const STAYS_BEHIND = [
  "",
  "stays on this server, not moved:",
  "  events with no item (item_id null)",
  "  the host and personal tables: config and settings, secrets, credential checks, people, email, calendar,",
  "  Slack and WhatsApp messages, standups, alert acks, job runs, GitHub deliveries and the night lock",
];

/** A refused step still writes its report, then fails with the same text. */
function refused(dir: string, step: string, [head, ...reasons]: string[]): AppError {
  const text = [head, ...reasons.map((r) => `  ${r}`)].join("\n");
  mkdirSync(dir, { recursive: true });
  finish(dir, step, { ok: false, report: text });
  return new AppError(text);
}

// --- import -----------------------------------------------------------------------------------------------

async function uniqueIndexes(run: Run, table: MovedTable): Promise<string[][]> {
  const rows = await run(sql`SELECT array_to_json(array_agg(a.attname::text ORDER BY k.ord))::text AS cols
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indrelid = ${ident(table)}::regclass AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
    GROUP BY i.indexrelid`);
  return rows.map((r) => JSON.parse(String(r.cols)) as string[]);
}

/** Every row of the files whose key, or any other unique value, the target already holds. */
async function collisions(run: Run, manifest: Manifest, files: Map<MovedTable, Row[]>): Promise<string[]> {
  const found: string[] = [];
  for (const t of MOVED_TABLES) {
    if (t === "tag") continue;
    const entry = manifest.tables[t]!;
    if (entry.keys.length > 0) {
      const hit = await run(sql`SELECT ${sql.raw(keyExpr(t))}::text AS k, count(*) OVER () AS n FROM ${sql.raw(ident(t))} WHERE ${byKeys(t, entry.keys)} ORDER BY 1 LIMIT 20`);
      if (hit.length > 0) found.push(`${t} (${entry.key.join(", ")}): ${first20(hit.map((h) => JSON.parse(String(h.k)) as string[]), Number(hit[0]!.n))}`);
    }
    if (t === "item_tag") continue;
    for (const cols of await uniqueIndexes(run, t)) {
      if (cols.join() === entry.key.join()) continue;
      const values = files
        .get(t)!
        .filter((r) => cols.every((c) => r[c] !== null && r[c] !== undefined))
        .map((r) => cols.map((c) => String(r[c])));
      if (values.length === 0) continue;
      const expr = `jsonb_build_array(${cols.map((c) => `${ident(c)}::text`).join(", ")})`;
      const hit = await run(sql`SELECT ${sql.raw(expr)}::text AS k, count(*) OVER () AS n FROM ${sql.raw(ident(t))} WHERE ${sql.raw(expr)} IN (SELECT jsonb_array_elements(${jsonParam(values)})) ORDER BY 1 LIMIT 20`);
      if (hit.length > 0) found.push(`${t} (${cols.join(", ")}): ${first20(hit.map((h) => JSON.parse(String(h.k)) as string[]), Number(hit[0]!.n))}`);
    }
  }
  return found;
}

const BATCH = 500;

async function insertRows(run: Run, table: MovedTable, columns: string[], rows: Row[]): Promise<void> {
  const cols = columns.map(ident).join(", ");
  for (let i = 0; i < rows.length; i += BATCH) {
    await run(sql`INSERT INTO ${sql.raw(ident(table))} (${sql.raw(cols)}) OVERRIDING SYSTEM VALUE
      SELECT ${sql.raw(cols)} FROM jsonb_populate_recordset(NULL::${sql.raw(ident(table))}, ${jsonParam(rows.slice(i, i + BATCH))})`);
  }
}

/** Point every identity sequence of the moved tables past the largest id, so the next insert cannot collide. */
async function resetSequences(run: Run, meta: Map<MovedTable, TableMeta>): Promise<string[]> {
  const lines: string[] = [];
  for (const t of MOVED_TABLES) {
    for (const column of meta.get(t)!.identity) {
      const seq = await run(sql`SELECT pg_get_serial_sequence(${ident(t)}, ${column}) AS seq`);
      const name = seq[0]?.seq;
      if (typeof name !== "string") continue;
      const set = await run(sql`SELECT setval(${name}::regclass, GREATEST(
          (SELECT coalesce(max(${sql.raw(ident(column))}), 0) + 1 FROM ${sql.raw(ident(t))}),
          (SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM ${sql.raw(name)})), false)::text AS next`);
      lines.push(`  ${t}.${column} next ${set[0]?.next}`);
    }
  }
  return lines;
}

export async function importMove(store: Store, dir: string): Promise<StepResult> {
  requirePostgres(store);
  const manifest = readManifest(join(dir, "manifest.json"));
  const files = readTables(dir, manifest);
  checkFiles(manifest, files);
  const lines = await inTransaction(store, false, async (run) => {
    const meta = await describe(run);
    const hits = await collisions(run, manifest, files);
    if (hits.length > 0) {
      throw refused(dir, "import", ["nothing was imported: the target already holds these rows:", ...hits]);
    }
    const reused: string[] = [];
    const out: string[] = [];
    for (const t of MOVED_TABLES) {
      const rows = files.get(t)!;
      if (t === "tag") {
        const names = rows.map((r) => String(r.name));
        const before = await run(sql`SELECT name FROM tag WHERE ${inList("name", names)}`);
        reused.push(...before.map((r) => String(r.name)).sort());
        await run(sql`INSERT INTO tag (name) SELECT jsonb_array_elements_text(${jsonParam(names)}) ON CONFLICT (name) DO NOTHING`);
        out.push(`  tag: ${names.length - before.length} added, ${before.length} reused`);
        continue;
      }
      if (t === "item_tag") {
        const oldNames = tagNamesOf(files.get("tag")!);
        const target = await run(sql`SELECT id, name FROM tag WHERE ${inList("name", [...oldNames.values()])}`);
        const idByName = new Map(target.map((r) => [String(r.name), r.id]));
        const mapped = rows.map((r) => ({ ...r, tag_id: idByName.get(oldNames.get(String(r.tag_id))!) ?? null }));
        await insertRows(run, t, manifest.tables[t]!.columns, mapped);
      } else {
        await insertRows(run, t, manifest.tables[t]!.columns, rows);
      }
      out.push(`  ${t}: ${rows.length}`);
    }
    const sequences = await resetSequences(run, meta);
    await run(sql`UPDATE project SET status = 'active' WHERE ${inList("id", manifest.projects.map((p) => p.id))}`);
    return [
      `imported ${manifest.projects.map((p) => p.id).join(", ")} from ${dir}, now active`,
      "",
      "rows:",
      ...out,
      ...(reused.length > 0 ? ["", `tags already here, reused by name: ${reused.join(", ")}`] : []),
      "",
      "identity sequences:",
      ...sequences,
    ];
  });
  const verified = await verifyAgainst(store, manifest);
  return finish(dir, "import", { ok: verified.ok, report: [...lines, "", verified.report].join("\n") });
}

// --- verify -----------------------------------------------------------------------------------------------

async function verifyAgainst(store: Store, manifest: Manifest): Promise<StepResult> {
  return inTransaction(store, true, async (run) => {
    const body: string[][] = [];
    let ok = true;
    for (const t of MOVED_TABLES) {
      const entry = manifest.tables[t]!;
      const m = measure(entry.hashColumns, await liveRows(run, t, entry));
      const match = m.rows === entry.rows && m.sha256 === entry.sha256;
      if (!match) ok = false;
      body.push([t, String(entry.rows), String(m.rows), entry.sha256.slice(0, 16), m.sha256.slice(0, 16), match ? "ok" : "MISMATCH"]);
    }
    const lines = table(["table", "rows", "here", "sha256", "here", ""], body);
    return { ok, report: [ok ? "verify: every table matches the manifest" : "verify: MISMATCH, see the rows marked below", "", ...lines].join("\n") };
  });
}

export async function verifyMove(store: Store, dir: string): Promise<StepResult> {
  requirePostgres(store);
  return finish(dir, "verify", await verifyAgainst(store, readManifest(join(dir, "manifest.json"))));
}

// --- archive ----------------------------------------------------------------------------------------------

/** Secrets never move, retired versions included: export and archive refuse while any row is left. */
async function secretRefusals(run: Run, projectIds: readonly string[]): Promise<string[]> {
  const secrets = await run(sql`SELECT DISTINCT project_id, name FROM project_secret WHERE ${inList("project_id", [...projectIds])} ORDER BY project_id, name`);
  return projectIds.flatMap((p) => {
    const names = secrets.filter((r) => r.project_id === p).map((r) => String(r.name));
    return names.length === 0
      ? []
      : [`${p} holds project secrets (${names.join(", ")}), which never move: set each fresh on the team server with ob env set, then set the project active, remove each here with ob env rm, and set it moving again`];
  });
}

/**
 * A team that moved with the export but holds none of the moved projects now (a local edit took them out) is no longer
 * selected, so its rows added since would not be held; archiving its exported row would cascade them away.
 */
async function lostTeamRefusals(s: Store, exported: readonly Row[], sel: { rows: Map<MovedTable, Row[]> }): Promise<string[]> {
  const selected = new Set(sel.rows.get("project_group")!.map((r) => String(r.name)));
  const lost = exported.map((r) => String(r.name)).filter((name) => !selected.has(name));
  if (lost.length === 0) return [];
  const t = s.t.team;
  const live = (await s.q.select({ name: t.name }).from(t).where(inArray(t.name, lost))) as { name: string }[];
  return live.map(
    ({ name }) => `team ${name} moved with the export, but none of the moved projects is in it now: put them back in team ${name}, or archive by hand`,
  );
}

export async function archiveMove(store: Store, manifestPath: string, now: () => Date = () => new Date()): Promise<StepResult> {
  requirePostgres(store);
  const dir = dirname(manifestPath);
  const manifest = readManifest(manifestPath);
  const files = readTables(dir, manifest);
  const projectIds = manifest.projects.map((p) => p.id);
  const result = await inTransaction(store, false, async (run, s) => {
    const meta = await describe(run);
    const present = await run(sql`SELECT id, status FROM project WHERE ${inList("id", projectIds)}`);
    const notMoving = present.filter((p) => p.status !== "moving").map((p) => `${p.id} is ${p.status ?? "active"}`);
    if (notMoving.length > 0) throw refused(dir, "archive", [`nothing was archived: archive takes only projects still moving (${notMoving.join(", ")})`]);
    const sel = await selectMove(run, s, meta, present.map((p) => String(p.id)));
    // The selection is worked out again; anything it now refuses (a team that gained a project) archives nothing.
    const late = [...sel.refusals, ...(await secretRefusals(run, projectIds)), ...(await lostTeamRefusals(s, files.get("project_group")!, sel))];
    if (late.length > 0) throw refused(dir, "archive", ["nothing was archived:", ...late]);
    const tagNames = tagNamesOf(files.get("tag")!);
    const liveTagNames = tagNamesOf(await run(sql`SELECT id, name FROM tag`));

    const archive = new Map<MovedTable, Map<string, Row>>();
    const staying = new Map<MovedTable, Row[]>();
    const report: string[] = [];
    const left: string[] = [];
    for (const t of MOVED_TABLES) {
      if (t === "tag") continue;
      const entry = manifest.tables[t]!;
      const fileRows = files.get(t)!;
      const fileHash = hashRows(t, fileRows, tagNames);
      const exported = new Map(fileRows.map((r, i) => [JSON.stringify(keyOf(entry.key, fileHash[i]!)), r]));
      const exportedCanon = new Map(fileHash.map((r) => [JSON.stringify(keyOf(entry.key, r)), canonical(entry.hashColumns, r)]));
      const live = new Map((await liveRows(run, t, entry)).map((r) => [JSON.stringify(liveKey(t, entry, r)), canonical(entry.hashColumns, r)]));
      const current = hashRows(t, sel.rows.get(t)!, liveTagNames);
      const fullCurrent = sel.rows.get(t)!;
      const leftover = current.map((r, i) => [JSON.stringify(keyOf(entry.key, r)), fullCurrent[i]!] as const).filter(([k]) => !exported.has(k));
      const gone = [...exported.keys()].filter((k) => !live.has(k));
      const changed = [...exported.keys()].filter((k) => live.has(k) && live.get(k) !== exportedCanon.get(k));
      const keep = new Map([...exported].filter(([k]) => live.has(k) && !changed.includes(k)));
      archive.set(t, keep);
      const stay: Row[] = leftover.map(([, r]) => r);
      for (const k of changed) stay.push(...(await run(sql`SELECT * FROM ${sql.raw(ident(t))} WHERE ${byKeys(t, [JSON.parse(k) as string[]])}`)));
      staying.set(t, stay);
      const named = (what: string, keys: string[]) => (keys.length > 0 ? [`  ${t}: ${keys.length} ${what}: ${first20(keys.map((k) => JSON.parse(k) as string[]))}`] : []);
      left.push(...named("added after the export, left live", leftover.map(([k]) => k)), ...named("changed after the export, left live", changed), ...named("gone before the archive", gone));
    }

    // A link to an item that stays, made after the export, stays live with its moved item. A link that was exported is
    // already on the target, so it holds nothing live; it is settled with its items below.
    const linkKey = (l: Row) => JSON.stringify(keyOf(keyColumns("item_link"), l));
    const exportedLinks = new Set(manifest.tables.item_link!.keys.map((k) => JSON.stringify(k)));
    const knownCross = new Set(manifest.dropped.item_link.map(linkKey));
    const newCross = sel.dropped.filter((l) => !knownCross.has(linkKey(l)) && !exportedLinks.has(linkKey(l)));
    if (newCross.length > 0) {
      staying.get("item_link")!.push(...newCross);
      left.push(`  item_link: ${newCross.length} link(s) to items that stay, added after the export, left live: ${first20(newCross.map((l) => keyOf(keyColumns("item_link"), l)))}`);
    }
    // The links dropped at export go with their moved end, as the delete would cascade them anyway.
    const exportedItems = new Set(manifest.tables.item!.keys.map((k) => k[0]));
    for (const l of manifest.dropped.item_link) archive.get("item_link")!.set(linkKey(l), l);

    // A row that stays keeps every row it points at, so the delete never cascades into a live row.
    const held: string[] = [];
    const queue: [MovedTable, Row][] = [...staying].flatMap(([t, rows]) => rows.map((r) => [t, r] as [MovedTable, Row]));
    const keyText = (t: MovedTable, row: Row) => keyOf(keyColumns(t).filter((x) => x !== "tag_name"), row).join("/");
    const hold = (parent: MovedTable, k: string, row: Row, why: string) => {
      archive.get(parent)!.delete(k);
      held.push(`  ${parent} ${keyText(parent, row)}: kept live for ${why}`);
      queue.push([parent, row]);
    };
    while (queue.length > 0) {
      const [child, row] = queue.pop()!;
      for (const [c, column, parent] of PARENTS) {
        if (c !== child || row[column] === null || row[column] === undefined) continue;
        const k = JSON.stringify([String(row[column])]);
        const parentRow = archive.get(parent)?.get(k);
        if (parentRow) hold(parent, k, parentRow, `${child} ${keyText(child, row)}`);
      }
    }
    // What is left live is whole: an item that stays keeps its details, refs, tags, events and build rows, and a
    // scheduled job that stays keeps its runs. The live table says what stays, because an item now in another
    // project, or a job now in another team, is no longer in the selection.
    const stayingIds = async (t: "item" | "scheduled_job"): Promise<Set<string>> => {
      const entry = manifest.tables[t]!;
      const exported = (await liveRows(run, t, entry)).map((r) => liveKey(t, entry, r)[0]!);
      const live = [...exported, ...ids(sel.rows.get(t)!).map(String)];
      return new Set(live.filter((id) => !archive.get(t)!.has(JSON.stringify([id]))));
    };
    const keepWith = async (t: MovedTable, what: string, owners: Set<string>, ownersOf: (row: Row) => Promise<unknown[]> | unknown[]) => {
      for (const [k, row] of archive.get(t)!) {
        const owner = (await ownersOf(row)).map(String).find((o) => owners.has(o));
        if (owner === undefined) continue;
        archive.get(t)!.delete(k);
        held.push(`  ${t} ${(JSON.parse(k) as string[]).join("/")}: kept live with ${what} ${owner}`);
      }
    };
    const stayingItems = await stayingIds("item");
    for (const t of [...DETAIL_TABLES, "item_tag", "event"] as const) await keepWith(t, "item", stayingItems, (r) => [r.item_id]);
    // A build row with no item recorded belongs to the item the export resolved its ticket ref to, and to the item the
    // ref names today: it stays live when either one does.
    await keepWith("spinoff", "item", stayingItems, async (r) =>
      r.item_id ? [r.item_id] : [manifest.build_items?.[String(r.id)], await ticketItemIdFor(s, String(r.ticket_ref))].filter((x) => x != null),
    );
    await keepWith("scheduled_job_run", "job", await stayingIds("scheduled_job"), (r) => [r.job_id]);
    const archivedProjects = new Set([...archive.get("project")!.keys()].map((k) => (JSON.parse(k) as string[])[0]));
    for (const p of manifest.projects) {
      if (archivedProjects.has(p.id) || p.key === null) continue;
      const k = JSON.stringify([p.key]);
      if (archive.get("ref_counter")!.delete(k)) held.push(`  ref_counter ${p.key}: kept live with project ${p.id}`);
    }
    // A dropped link whose moved end stays live stays with it.
    const archivedItems = archive.get("item")!;
    const crossLinks = manifest.dropped.item_link.filter((l) =>
      [l.from_item, l.to_item].every((end) => !exportedItems.has(String(end)) || archivedItems.has(JSON.stringify([String(end)]))),
    );
    for (const l of manifest.dropped.item_link) if (!crossLinks.includes(l)) archive.get("item_link")!.delete(linkKey(l));
    // An exported link is archived when either of its items is (the delete would cascade it anyway), and otherwise
    // stays live with both. Each one with an item left live is reported.
    const links: string[] = [];
    const isArchived = (end: string) => archivedItems.has(JSON.stringify([end]));
    for (const [k, l] of archive.get("item_link")!) {
      if (!exportedLinks.has(k)) continue;
      const ends = [String(l.from_item), String(l.to_item)];
      const gone = ends.filter(isArchived);
      if (gone.length === 2) continue;
      const name = `  item_link ${(JSON.parse(k) as string[]).join("/")}: exported, `;
      if (gone.length === 1) links.push(`${name}archived with item ${gone[0]}; item ${ends.find((e) => e !== gone[0])} stays`);
      else {
        archive.get("item_link")!.delete(k);
        links.push(`${name}left live: both its items stay`);
      }
    }

    const at = now().toISOString();
    const counts: string[][] = [];
    for (const t of MOVED_TABLES) {
      if (t === "tag") continue;
      const keys = [...archive.get(t)!.keys()].map((k) => JSON.parse(k) as string[]);
      counts.push([t, String(keys.length), String(staying.get(t)!.length)]);
      if (keys.length === 0) continue;
      const cols = columnsOf(meta, t).map(ident).join(", ");
      const from = columnsOf(meta, t).map((c) => `${ident(t)}.${ident(c)}`).join(", ");
      await run(sql`INSERT INTO ${sql.raw(ident(`archive_${t}`))} (${sql.raw(cols)}, archived_at)
        SELECT ${sql.raw(from)}, ${at} FROM ${sql.raw(ident(t))} WHERE ${byKeys(t, keys)}`);
    }
    for (const t of [...MOVED_TABLES].reverse()) {
      if (t === "tag") continue;
      const keys = [...archive.get(t)!.keys()].map((k) => JSON.parse(k) as string[]);
      if (keys.length > 0) await run(sql`DELETE FROM ${sql.raw(ident(t))} WHERE ${byKeys(t, keys)}`);
    }
    report.push(
      `archived ${projectIds.join(", ")} into the archive_* tables at ${at}`,
      "",
      ...table(["table", "archived", "left live"], counts),
    );
    if (crossLinks.length > 0) report.push("", `archived ${crossLinks.length} dropped link(s) with their moved item`);
    if (links.length > 0) report.push("", "EXPORTED LINKS with an item left live:", ...links);
    if (left.length > 0 || held.length > 0) report.push("", "LEFT LIVE, not on the target:", ...left, ...held);
    report.push(...STAYS_BEHIND);
    return { ok: left.length === 0 && held.length === 0, report: report.join("\n") };
  });
  return finish(dir, "archive", result);
}
