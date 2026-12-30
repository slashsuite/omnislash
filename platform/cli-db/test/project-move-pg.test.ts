// Moving projects between two real Postgres databases: export, import, verify and archive, end to end.
// Real local clusters over a unix socket (the harness in apps/cli/test/pg), no network, no live database.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordStaleBuilder } from "../../../apps/cli/src/role-tick.ts";
import { updateArchitectPolicy } from "../../../apps/cli/src/architect-activity.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { archiveMove, exportMove, importMove, MOVED_TABLES, verifyMove } from "../../../apps/cli/src/project-move.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";

type PgLease = Awaited<ReturnType<typeof leaseRealPgDb>>;

const NOW = "2026-12-01 10:00:00";

interface Db {
  lease: PgLease;
  store: Store;
  run(text: string): Promise<Record<string, unknown>[]>;
}

async function db(): Promise<Db> {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const run = async (text: string) => (await lease.sql.unsafe(text)) as unknown as Record<string, unknown>[];
  return { lease, store, run };
}

async function done(...dbs: Db[]): Promise<void> {
  for (const d of dbs) {
    await d.store.close?.();
    await d.lease.release();
  }
}

function scratch(): string {
  return join(mkdtempSync(join(tmpdir(), "project-move-")), "out");
}

/** Two work projects sharing a team, and one personal project with an item linked from a work item. */
async function seed(d: Db): Promise<void> {
  await d.run(`INSERT INTO project_group (name, created_at) VALUES ('crew', '${NOW}')`);
  await d.run(`INSERT INTO project (id, name, kind, git_remote, created_at, key, group_name, status) VALUES
    ('alpha', 'alpha', 'work', 'git@github.com:acme/alpha.git', '${NOW}', 'ALP', 'crew', 'moving'),
    ('beta', 'beta', 'work', NULL, '${NOW}', 'BET', 'crew', 'moving'),
    ('home', 'home', 'home', NULL, '${NOW}', 'HOM', NULL, 'active')`);
  await d.run(`INSERT INTO item (id, type, title, status, project_id, ref, created_at, updated_at) VALUES
    ('a1', 'task', 'first alpha', 'open', 'alpha', 'ALP-1', '${NOW}', '${NOW}'),
    ('a2', 'task', 'second alpha', 'open', 'alpha', 'ALP-2', '${NOW}', '${NOW}'),
    ('b1', 'decision', 'beta call', 'open', 'beta', 'BET-1', '${NOW}', '${NOW}'),
    ('h1', 'task', 'personal', 'open', 'home', 'HOM-1', '${NOW}', '${NOW}')`);
  await d.run(`INSERT INTO task_detail (item_id, points, branch) VALUES ('a1', 3, 'alp-1'), ('h1', 1, NULL)`);
  await d.run(`INSERT INTO decision_detail (item_id, context, choice) VALUES ('b1', 'why', 'this')`);
  await d.run(`INSERT INTO item_ref (ref, item_id, created_at) VALUES
    ('ALP-1', 'a1', '${NOW}'), ('ALP-2', 'a2', '${NOW}'), ('BET-1', 'b1', '${NOW}'), ('HOM-1', 'h1', '${NOW}'), ('OLD-1', 'a1', '${NOW}')`);
  await d.run(`INSERT INTO tag (id, name) VALUES (50, 'shared'), (51, 'alpha-only'), (52, 'home-tag')`);
  await d.run(`INSERT INTO item_tag (item_id, tag_id) VALUES ('a1', 50), ('a2', 51), ('b1', 50), ('h1', 52)`);
  await d.run(`INSERT INTO item_link (from_item, to_item, rel_type) VALUES ('a1', 'b1', 'blocks'), ('a2', 'h1', 'relates')`);
  await d.run(`INSERT INTO event (id, ts, source, type, item_id, payload) VALUES
    (900, '${NOW}', 'cli', 'created', 'a1', '{}'), (901, '${NOW}', 'cli', 'created', 'b1', '{}'), (902, '${NOW}', 'cli', 'created', 'h1', '{}')`);
  await d.run(`SELECT setval(pg_get_serial_sequence('event', 'id'), 902)`);
  await d.run(`SELECT setval(pg_get_serial_sequence('tag', 'id'), 52)`);
  await d.run(`INSERT INTO ref_counter (key, next_seq) VALUES ('ALP', 3), ('BET', 2), ('HOM', 2)`);
  await d.run(`INSERT INTO spinoff (id, ticket_ref, repo, branch, worktree, mode, brief, status, request_at, item_id) VALUES
    (70, 'ALP-1', 'alpha', 'alp-1', '/w/alpha.alp-1', 'interactive', 'build it', 'landed', '${NOW}', 'a1'),
    (71, 'HOM-1', 'home', 'hom-1', '/w/home.hom-1', 'interactive', 'build it', 'landed', '${NOW}', 'h1')`);
  await d.run(`SELECT setval(pg_get_serial_sequence('spinoff', 'id'), 71)`);
  await d.run(`INSERT INTO agent (id, ticket, worktree, started_at, heartbeat_at, ttl_s) VALUES
    ('alp-1', 'ALP-1', '/w/alpha.alp-1', '${NOW}', '${NOW}', 600), ('muse-crew', NULL, NULL, '${NOW}', '${NOW}', 600),
    ('hom-1', 'HOM-1', '/w/home.hom-1', '${NOW}', '${NOW}', 600)`);
  await d.run(`INSERT INTO lease (resource, holder) VALUES ('ticket:ALP-1', 'alp-1'), ('ticket:HOM-1', 'hom-1'), ('cpu:browser', 'someone')`);
  await d.run(`INSERT INTO role_run (team, role, t3_host, started_at, last_activity_at) VALUES ('crew', 'muse', 'local', '${NOW}', '${NOW}')`);
  await d.run(`INSERT INTO role_message (team, role, from_actor, kind, body, created_at) VALUES ('crew', 'muse', 'owner', 'note', 'hello', '${NOW}')`);
  await d.run(`INSERT INTO deploy (target, host, unit, sha, at, result) VALUES
    ('alpha', 'h', 'u', 'abc', '${NOW}', 'ok'), ('home', 'h', 'u', 'def', '${NOW}', 'ok')`);
}

async function count(d: Db, text: string): Promise<number> {
  return Number((await d.run(text))[0]!.n);
}

test("two work projects move to an empty server whole, and the personal one stays behind", async () => {
  const source = await db();
  const target = await db();
  try {
    await seed(source);
    // The target already knows one tag by name, under another id.
    await target.run(`INSERT INTO tag (id, name) VALUES (7, 'shared')`);
    await target.run(`SELECT setval(pg_get_serial_sequence('tag', 'id'), 7)`);
    const out = scratch();

    const exported = await exportMove(source.store, ["alpha", "beta"], out);
    expect(exported.ok).toBe(true);
    expect(exported.report).toContain("item_link a2 -> h1 (relates)");
    expect(readFileSync(join(out, "report-export.txt"), "utf8")).toContain("item_link a2 -> h1");
    expect(readFileSync(join(out, "report-export.txt"), "utf8")).toContain("events with no item (item_id null)");
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    expect(manifest.tables.item.keys).toEqual([["a1"], ["a2"], ["b1"]]);
    expect(manifest.tables.agent.keys).toEqual([["alp-1"], ["muse-crew"]]);
    expect(manifest.tables.lease.keys).toEqual([["ticket:ALP-1"]]);
    expect(manifest.tables.deploy.keys).toEqual([["alpha"]]);

    const imported = await importMove(target.store, out);
    expect(imported.ok).toBe(true);
    expect(imported.report).toContain("tags already here, reused by name: shared");
    expect((await verifyMove(source.store, out)).ok).toBe(true);
    const verified = await verifyMove(target.store, out);
    expect(verified.ok).toBe(true);
    expect(existsSync(join(out, "report-verify.txt"))).toBe(true);

    expect(await target.run(`SELECT id, status FROM project ORDER BY id`)).toEqual([
      { id: "alpha", status: "active" },
      { id: "beta", status: "active" },
    ]);
    expect(await count(target, `SELECT count(*) AS n FROM item WHERE id = 'h1'`)).toBe(0);
    expect(await target.run(`SELECT from_item, to_item FROM item_link`)).toEqual([{ from_item: "a1", to_item: "b1" }]);
    expect(await target.run(`SELECT it.item_id, t.id, t.name FROM item_tag it JOIN tag t ON t.id = it.tag_id ORDER BY it.item_id`)).toEqual([
      { item_id: "a1", id: 7, name: "shared" },
      { item_id: "a2", id: 8, name: "alpha-only" },
      { item_id: "b1", id: 7, name: "shared" },
    ]);
    expect(await count(target, `SELECT count(*) AS n FROM tag WHERE name = 'home-tag'`)).toBe(0);
    expect(await target.run(`SELECT id FROM event ORDER BY id`)).toEqual([{ id: 900 }, { id: 901 }]);
    expect(await count(target, `SELECT count(*) AS n FROM project_group WHERE name = 'crew'`)).toBe(1);

    // Every identity sequence of a moved table hands out an id past the largest one now there.
    const identities = await target.run(`SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND is_identity = 'YES'`);
    const moved = new Set<string>(MOVED_TABLES);
    const stale: string[] = [];
    for (const row of identities.filter((r) => moved.has(String(r.table_name)))) {
      const t = String(row.table_name);
      const c = String(row.column_name);
      const state = (await target.run(`SELECT last_value, is_called FROM ${String((await target.run(`SELECT pg_get_serial_sequence('${t}', '${c}') AS s`))[0]!.s)}`))[0]!;
      const next = state.is_called ? Number(state.last_value) + 1 : Number(state.last_value);
      const max = await count(target, `SELECT coalesce(max("${c}"), 0) AS n FROM "${t}"`);
      if (next <= max) stale.push(`${t}.${c} would hand out ${next}, max ${max}`);
    }
    expect(stale).toEqual([]);
    const fresh = await target.run(`INSERT INTO event (ts, source, type, item_id) VALUES ('${NOW}', 'cli', 'noted', 'a1') RETURNING id`);
    expect(Number(fresh[0]!.id)).toBeGreaterThan(901);
    const build = await target.run(`INSERT INTO spinoff (ticket_ref, repo, branch, worktree, mode, brief, status, request_at) VALUES ('ALP-2', 'alpha', 'b', '/w', 'interactive', 'x', 'landed', '${NOW}') RETURNING id`);
    expect(Number(build[0]!.id)).toBeGreaterThan(70);
  } finally {
    await done(source, target);
  }
}, 120_000);

test("a move strips pending authority from the files, imported alert and source archive", async () => {
  const source = await db();
  const target = await db();
  try {
    await seed(source);
    const at = "2020-01-01T00:00:00Z";
    const hint = { ref: "ALP-1", stamp: `building@${at}` };
    await source.run("UPDATE project SET status = 'active' WHERE id = 'alpha'");
    await source.run(`UPDATE spinoff SET status = 'launched', launcher = 't3', launched_at = '${at}' WHERE id = 70`);
    await updateArchitectPolicy(source.store, "crew", { restartLocked: true });
    const id = await recordStaleBuilder(source.store, "crew", hint);
    expect(id).toBeNumber();
    expect(await source.run(`SELECT stale_occurrence FROM role_message WHERE id = ${id}`)).toEqual([{ stale_occurrence: expect.any(String) }]);
    await source.run("UPDATE spinoff SET status = 'landed' WHERE id = 70");
    await source.run("UPDATE project SET status = 'moving' WHERE id = 'alpha'");
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    const manifestPath = join(out, "manifest.json");
    const mailPath = join(out, "role_message.json");
    const text = readFileSync(manifestPath, "utf8");
    const mail = readFileSync(mailPath, "utf8");
    expect(text).not.toContain("stale_occurrence");
    expect(mail).not.toContain("stale_occurrence");
    const forged = JSON.parse(text);
    forged.tables.role_message.columns.push("stale_occurrence");
    writeFileSync(manifestPath, JSON.stringify(forged));
    await expect(importMove(target.store, out)).rejects.toThrow("private role_message");
    writeFileSync(manifestPath, text);
    const rows = JSON.parse(mail);
    rows[0].stale_occurrence = "forged";
    writeFileSync(mailPath, JSON.stringify(rows));
    await expect(importMove(target.store, out)).rejects.toThrow("private role_message");
    writeFileSync(mailPath, mail);
    expect((await importMove(target.store, out)).ok).toBe(true);
    expect((await archiveMove(source.store, manifestPath)).ok).toBe(true);
    expect(await source.run(`SELECT stale_occurrence FROM archive_role_message WHERE id = ${id}`)).toEqual([{ stale_occurrence: null }]);
    expect(await source.run(`SELECT id FROM role_message WHERE id = ${id}`)).toEqual([]);
    await target.run("UPDATE spinoff SET status = 'launched' WHERE id = 70");
    expect(await recordStaleBuilder(target.store, "crew", hint)).toBeNull();
    expect(await target.run(`SELECT stale_occurrence, architect_intent FROM role_message WHERE id = ${id}`))
      .toEqual([{ stale_occurrence: null, architect_intent: null }]);
    expect(await target.run("SELECT * FROM architect_event")).toEqual([]);
  } finally {
    await done(source, target);
  }
}, 120_000);

test("an import onto a server that already holds one of the event ids writes nothing and names the row", async () => {
  const source = await db();
  const target = await db();
  try {
    await seed(source);
    await target.run(`INSERT INTO event (id, ts, source, type) VALUES (901, '${NOW}', 'cli', 'unrelated')`);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    const refused = importMove(target.store, out);
    await expect(refused).rejects.toThrow(/event \(id\): 901/);
    await expect(refused).rejects.toThrow(/nothing was imported/);
    expect(await count(target, `SELECT count(*) AS n FROM project`)).toBe(0);
    expect(await count(target, `SELECT count(*) AS n FROM item`)).toBe(0);
    expect(await count(target, `SELECT count(*) AS n FROM event`)).toBe(1);
  } finally {
    await done(source, target);
  }
}, 120_000);

test("export refuses by name a project not moving, one with a running build and one holding a secret, and writes only its report", async () => {
  const source = await db();
  try {
    await source.run(`INSERT INTO project (id, name, kind, created_at, key, status) VALUES
      ('still', 'still', 'work', '${NOW}', 'STL', 'active'),
      ('busy', 'busy', 'work', '${NOW}', 'BSY', 'moving'),
      ('keeps', 'keeps', 'work', '${NOW}', 'KPS', 'moving')`);
    await source.run(`INSERT INTO item (id, type, title, status, project_id, ref, created_at, updated_at) VALUES
      ('k1', 'task', 'busy item', 'open', 'busy', 'BSY-1', '${NOW}', '${NOW}')`);
    await source.run(`INSERT INTO spinoff (ticket_ref, repo, branch, worktree, mode, brief, status, request_at, item_id) VALUES
      ('BSY-1', 'busy', 'bsy-1', '/w/busy', 'interactive', 'go', 'launching', '${NOW}', 'k1')`);
    await source.run(`INSERT INTO project_secret (project_id, name, version, ciphertext, iv, auth_tag, created_by, created_at) VALUES
      ('keeps', 'API_KEY', 1, 'c', 'i', 'a', 'owner', '${NOW}')`);
    const out = scratch();
    const refused = exportMove(source.store, ["still", "busy", "keeps"], out);
    await expect(refused).rejects.toThrow(/still is active, not moving/);
    await expect(refused).rejects.toThrow(/busy: the build for BSY-1 \(row \d+\) is launching/);
    await expect(refused).rejects.toThrow(/keeps holds project secrets \(API_KEY\)/);
    expect(existsSync(join(out, "manifest.json"))).toBe(false);
    const report = readFileSync(join(out, "report-export.txt"), "utf8");
    expect(report).toContain("nothing was exported:");
    expect(report).toContain("still is active, not moving");
  } finally {
    await done(source);
  }
}, 120_000);

test("archive moves exactly the exported rows out of live, and keeps an item added since, reporting it", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item (id, type, title, status, project_id, ref, created_at, updated_at) VALUES
      ('a3', 'task', 'written during the move', 'open', 'alpha', 'ALP-3', '${NOW}', '${NOW}')`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(archived.report).toContain("item: 1 added after the export, left live: a3");
    expect(archived.report).toContain("project alpha: kept live for item a3");
    expect(readFileSync(join(out, "report-archive.txt"), "utf8")).toContain("a3");
    expect(readFileSync(join(out, "report-archive.txt"), "utf8")).toContain("stays on this server, not moved:");

    expect(await source.run(`SELECT id FROM archive_item ORDER BY id`)).toEqual([{ id: "a1" }, { id: "a2" }, { id: "b1" }]);
    expect(await source.run(`SELECT id FROM item ORDER BY id`)).toEqual([{ id: "a3" }, { id: "h1" }]);
    expect(await source.run(`SELECT id FROM project ORDER BY id`)).toEqual([{ id: "alpha" }, { id: "home" }]);
    expect(await source.run(`SELECT id FROM archive_project`)).toEqual([{ id: "beta" }]);
    expect(await source.run(`SELECT from_item, to_item FROM archive_item_link ORDER BY from_item`)).toEqual([
      { from_item: "a1", to_item: "b1" },
      { from_item: "a2", to_item: "h1" },
    ]);
    expect(await source.run(`SELECT id FROM archive_event ORDER BY id`)).toEqual([{ id: 900 }, { id: 901 }]);
    expect(await source.run(`SELECT id FROM event ORDER BY id`)).toEqual([{ id: 902 }]);
    expect(await source.run(`SELECT resource FROM lease ORDER BY resource`)).toEqual([{ resource: "cpu:browser" }, { resource: "ticket:HOM-1" }]);
    expect(await source.run(`SELECT id FROM archive_spinoff`)).toEqual([{ id: 70 }]);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item WHERE archived_at IS NULL`)).toBe(0);
    // alpha stays for a3, and keeps its ref counter so its next item is not numbered from 1 again.
    expect(await source.run(`SELECT key FROM ref_counter ORDER BY key`)).toEqual([{ key: "ALP" }, { key: "HOM" }]);
    expect(archived.report).toContain("ref_counter ALP: kept live with project alpha");
    // The tags stay: other projects may use them.
    expect(await count(source, `SELECT count(*) AS n FROM tag`)).toBe(3);
  } finally {
    await done(source);
  }
}, 120_000);

test("an item changed since the export stays live with its details, refs, tags, events and build rows, and is reported", async () => {
  const source = await db();
  try {
    await seed(source);
    await source.run(`INSERT INTO spinoff (id, ticket_ref, repo, branch, worktree, mode, brief, status, request_at, item_id) VALUES
      (72, 'BET-1', 'beta', 'bet-1', '/w/beta.bet-1', 'interactive', 'build it', 'landed', '${NOW}', 'b1')`);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`UPDATE item SET title = 'edited during the move' WHERE id = 'b1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(archived.report).toContain("item: 1 changed after the export, left live: b1");
    expect(archived.report).toContain("decision_detail b1: kept live with item b1");
    expect(await source.run(`SELECT id, title FROM item WHERE project_id = 'beta'`)).toEqual([{ id: "b1", title: "edited during the move" }]);
    expect(await count(source, `SELECT count(*) AS n FROM decision_detail WHERE item_id = 'b1'`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM item_ref WHERE item_id = 'b1'`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM item_tag WHERE item_id = 'b1'`)).toBe(1);
    expect(archived.report).toContain("event 901: kept live with item b1");
    expect(archived.report).toContain("spinoff 72: kept live with item b1");
    expect(await source.run(`SELECT id, item_id FROM event ORDER BY id`)).toEqual([{ id: 901, item_id: "b1" }, { id: 902, item_id: "h1" }]);
    expect(await source.run(`SELECT id FROM spinoff ORDER BY id`)).toEqual([{ id: 71 }, { id: 72 }]);
    // a1, which nobody touched, is archived with its event and its build row.
    expect(await source.run(`SELECT id FROM archive_event`)).toEqual([{ id: 900 }]);
    expect(await source.run(`SELECT id FROM archive_spinoff`)).toEqual([{ id: 70 }]);
    expect(await source.run(`SELECT id FROM project ORDER BY id`)).toEqual([{ id: "beta" }, { id: "home" }]);
    expect(await count(source, `SELECT count(*) AS n FROM project_group WHERE name = 'crew'`)).toBe(1);
    expect(await source.run(`SELECT id FROM archive_item ORDER BY id`)).toEqual([{ id: "a1" }, { id: "a2" }]);
  } finally {
    await done(source);
  }
}, 120_000);

test("an item moved to a project that stays after the export keeps its details, refs, tags, events and build rows", async () => {
  const source = await db();
  try {
    await seed(source);
    // Build rows with no item recorded: one by an old ref of a1, one by its id, one by the ref of an item nobody touches.
    await source.run(`INSERT INTO spinoff (id, ticket_ref, repo, branch, worktree, mode, brief, status, request_at) VALUES
      (72, 'OLD-1', 'alpha', 'old-1', '/w/alpha.old-1', 'interactive', 'build it', 'landed', '${NOW}'),
      (73, 'a1', 'alpha', 'a1', '/w/alpha.a1', 'interactive', 'build it', 'landed', '${NOW}'),
      (74, 'BET-1', 'beta', 'bet-1', '/w/beta.bet-1', 'interactive', 'build it', 'landed', '${NOW}')`);
    // Without its link to a1, b1 has nothing that holds it live.
    await source.run(`DELETE FROM item_link WHERE from_item = 'a1'`);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item_ref (ref, item_id, created_at) VALUES ('HOM-2', 'a1', '${NOW}')`);
    await source.run(`UPDATE item SET project_id = 'home', ref = 'HOM-2' WHERE id = 'a1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(await source.run(`SELECT id, project_id FROM item ORDER BY id`)).toEqual([
      { id: "a1", project_id: "home" },
      { id: "h1", project_id: "home" },
    ]);
    expect(await source.run(`SELECT item_id FROM task_detail ORDER BY item_id`)).toEqual([{ item_id: "a1" }, { item_id: "h1" }]);
    expect(await source.run(`SELECT ref FROM item_ref WHERE item_id = 'a1' ORDER BY ref`)).toEqual([{ ref: "ALP-1" }, { ref: "HOM-2" }, { ref: "OLD-1" }]);
    expect(await source.run(`SELECT tag_id FROM item_tag WHERE item_id = 'a1'`)).toEqual([{ tag_id: 50 }]);
    expect(await source.run(`SELECT id, item_id FROM event ORDER BY id`)).toEqual([{ id: 900, item_id: "a1" }, { id: 902, item_id: "h1" }]);
    expect(await source.run(`SELECT id FROM spinoff ORDER BY id`)).toEqual([{ id: 70 }, { id: 71 }, { id: 72 }, { id: 73 }]);
    for (const t of ["task_detail", "item_ref", "item_tag", "event"]) {
      expect(await count(source, `SELECT count(*) AS n FROM archive_${t} WHERE item_id = 'a1'`)).toBe(0);
    }
    for (const row of ["task_detail a1", "item_ref ALP-1", "item_ref OLD-1", "item_tag a1/shared", "event 900", "spinoff 70", "spinoff 72", "spinoff 73"]) {
      expect(archived.report).toContain(`  ${row}: kept live with item a1`);
    }
    // The items nobody touched are archived whole.
    expect(await source.run(`SELECT id FROM archive_item ORDER BY id`)).toEqual([{ id: "a2" }, { id: "b1" }]);
    expect(await source.run(`SELECT item_id FROM archive_decision_detail`)).toEqual([{ item_id: "b1" }]);
    expect(await source.run(`SELECT id FROM archive_event`)).toEqual([{ id: 901 }]);
    expect(await source.run(`SELECT id FROM archive_spinoff`)).toEqual([{ id: 74 }]);
  } finally {
    await done(source);
  }
}, 120_000);

test("a scheduled job moved to another team after the export keeps its runs", async () => {
  const source = await db();
  try {
    await seed(source);
    await source.run(`INSERT INTO project_group (name, created_at) VALUES ('other', '${NOW}')`);
    await source.run(`INSERT INTO scheduled_job (id, name, schedule_kind, schedule_expr, target_kind, team, role, prompt, created_at, updated_at) VALUES
      (30, 'moved', 'cron', '0 7 * * *', 'role', 'crew', 'muse', 'go', '${NOW}', '${NOW}'),
      (31, 'untouched', 'cron', '0 7 * * *', 'role', 'crew', 'muse', 'go', '${NOW}', '${NOW}')`);
    await source.run(`INSERT INTO scheduled_job_run (id, job_id, started_at, status) VALUES (40, 30, '${NOW}', 'ok'), (41, 30, '${NOW}', 'ok'), (42, 31, '${NOW}', 'ok')`);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`UPDATE scheduled_job SET team = 'other' WHERE id = 30`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(await source.run(`SELECT id, team FROM scheduled_job`)).toEqual([{ id: 30, team: "other" }]);
    expect(await source.run(`SELECT id FROM scheduled_job_run ORDER BY id`)).toEqual([{ id: 40 }, { id: 41 }]);
    expect(await source.run(`SELECT id FROM archive_scheduled_job_run`)).toEqual([{ id: 42 }]);
    expect(archived.report).toContain("scheduled_job_run 40: kept live with job 30");
    expect(archived.report).toContain("scheduled_job_run 41: kept live with job 30");
  } finally {
    await done(source);
  }
}, 120_000);

test("a link made after the export from a moved item to one that stays is kept live with the moved item", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item_link (from_item, to_item, rel_type) VALUES ('a1', 'h1', 'roadmap_member')`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(archived.report).toContain("item_link: 1 link(s) to items that stay, added after the export, left live: a1/h1/roadmap_member");
    expect(archived.report).toContain("item a1: kept live for item_link a1/h1/roadmap_member");
    expect(await source.run(`SELECT from_item, to_item, rel_type FROM item_link WHERE to_item = 'h1'`)).toEqual([
      { from_item: "a1", to_item: "h1", rel_type: "roadmap_member" },
    ]);
    expect(await count(source, `SELECT count(*) AS n FROM item WHERE id = 'a1'`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM task_detail WHERE item_id = 'a1'`)).toBe(1);
    // The link dropped at export still goes with its moved end, which was archived.
    expect(await source.run(`SELECT from_item, to_item FROM archive_item_link WHERE to_item = 'h1'`)).toEqual([{ from_item: "a2", to_item: "h1" }]);
  } finally {
    await done(source);
  }
}, 120_000);

test("an exported link whose item moved to a project that stays is left live with both items, and the report says why", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item_ref (ref, item_id, created_at) VALUES ('HOM-2', 'a1', '${NOW}')`);
    await source.run(`UPDATE item SET project_id = 'home', ref = 'HOM-2' WHERE id = 'a1'`);
    await source.run(`UPDATE item SET title = 'edited during the move' WHERE id = 'b1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(await source.run(`SELECT from_item, to_item, rel_type FROM item_link WHERE from_item = 'a1'`)).toEqual([
      { from_item: "a1", to_item: "b1", rel_type: "blocks" },
    ]);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item_link WHERE from_item = 'a1'`)).toBe(0);
    expect(archived.report).not.toMatch(/added after the export, left live: [^\n]*a1\/b1\/blocks/);
    expect(archived.report).toContain("item_link a1/b1/blocks: exported, left live: both its items stay");
  } finally {
    await done(source);
  }
}, 120_000);

test("an exported link does not keep an untouched item, its project or its team live", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item_ref (ref, item_id, created_at) VALUES ('HOM-2', 'a1', '${NOW}')`);
    await source.run(`UPDATE item SET project_id = 'home', ref = 'HOM-2' WHERE id = 'a1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(await source.run(`SELECT id FROM item ORDER BY id`)).toEqual([{ id: "a1" }, { id: "h1" }]);
    expect(await source.run(`SELECT id FROM archive_item ORDER BY id`)).toEqual([{ id: "a2" }, { id: "b1" }]);
    expect(await source.run(`SELECT id FROM project ORDER BY id`)).toEqual([{ id: "home" }]);
    expect(await count(source, `SELECT count(*) AS n FROM project_group WHERE name = 'crew'`)).toBe(0);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item_link WHERE from_item = 'a1' AND to_item = 'b1'`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM item_link WHERE from_item = 'a1'`)).toBe(0);
    expect(archived.report).toContain("item_link a1/b1/blocks: exported, archived with item b1; item a1 stays");
    expect(archived.report).not.toContain("kept live for item_link");
  } finally {
    await done(source);
  }
}, 120_000);

test("an exported link whose items both moved to a project that stays is left live", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO item_ref (ref, item_id, created_at) VALUES ('HOM-2', 'a1', '${NOW}')`);
    await source.run(`UPDATE item SET project_id = 'home', ref = 'HOM-2' WHERE id = 'a1'`);
    await source.run(`UPDATE item SET project_id = 'home' WHERE id = 'b1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(await source.run(`SELECT from_item, to_item FROM item_link WHERE from_item = 'a1'`)).toEqual([{ from_item: "a1", to_item: "b1" }]);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item_link WHERE from_item = 'a1'`)).toBe(0);
    expect(archived.report).toContain("item_link a1/b1/blocks: exported, left live: both its items stay");
  } finally {
    await done(source);
  }
}, 120_000);

test("a build row with no item stays with the item it was exported for when a ticket path claims its ref later", async () => {
  const source = await db();
  try {
    await seed(source);
    await source.run(`INSERT INTO item (id, type, title, status, project_id, created_at, updated_at) VALUES
      ('1133', 'task', 'numbered', 'open', 'alpha', '${NOW}', '${NOW}')`);
    await source.run(`INSERT INTO spinoff (id, ticket_ref, repo, branch, worktree, mode, brief, status, request_at) VALUES
      (75, '1133', 'alpha', 'n-1133', '/w/alpha.1133', 'interactive', 'build it', 'landed', '${NOW}')`);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    expect(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")).build_items).toEqual({ "75": "1133" });
    await source.run(`UPDATE item SET project_id = 'home' WHERE id = '1133'`);
    await source.run(`UPDATE item SET body = 'see wayfinder/tickets/1133-x.md' WHERE id = 'h1'`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(await count(source, `SELECT count(*) AS n FROM spinoff WHERE id = 75`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM archive_spinoff WHERE id = 75`)).toBe(0);
    expect(archived.report).toContain("spinoff 75: kept live with item 1133");
  } finally {
    await done(source);
  }
}, 120_000);

test("a team message added after the export keeps the moved team live", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    // The team's delete would cascade a new inbox message.
    await source.run(`INSERT INTO role_message (team, role, from_actor, kind, body, created_at) VALUES ('crew', 'muse', 'owner', 'note', 'late', '${NOW}')`);

    const archived = await archiveMove(source.store, join(out, "manifest.json"));
    expect(archived.ok).toBe(false);
    expect(archived.report).toContain("role_message: 1 added after the export, left live");
    expect(archived.report).toMatch(/project_group crew: kept live for role_message \d+/);
    expect(await source.run(`SELECT body FROM role_message ORDER BY id`)).toEqual([{ body: "late" }]);
    expect(await count(source, `SELECT count(*) AS n FROM project_group WHERE name = 'crew'`)).toBe(1);
    expect(await source.run(`SELECT id FROM project ORDER BY id`)).toEqual([{ id: "home" }]);
    expect(await source.run(`SELECT body FROM archive_role_message`)).toEqual([{ body: "hello" }]);
  } finally {
    await done(source);
  }
}, 120_000);

test("archive refuses, deleting nothing, when the moved team gained a project or a moved project a secret after the export", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`INSERT INTO project (id, name, kind, created_at, key, group_name, status) VALUES ('gamma', 'gamma', 'work', '${NOW}', 'GAM', 'crew', 'active')`);
    await source.run(`INSERT INTO role_message (team, role, from_actor, kind, body, created_at) VALUES ('crew', 'muse', 'owner', 'note', 'for gamma', '${NOW}')`);
    await source.run(`INSERT INTO project_secret (project_id, name, version, ciphertext, iv, auth_tag, created_by, created_at) VALUES
      ('beta', 'LATE_KEY', 1, 'c', 'i', 'a', 'owner', '${NOW}')`);

    const refused = archiveMove(source.store, join(out, "manifest.json"));
    await expect(refused).rejects.toThrow(/nothing was archived:\n {2}team crew is split: gamma would stay/);
    expect(readFileSync(join(out, "report-archive.txt"), "utf8")).toContain("team crew is split");
    expect(readFileSync(join(out, "report-archive.txt"), "utf8")).toContain("beta holds project secrets (LATE_KEY)");
    expect(await source.run(`SELECT body FROM role_message ORDER BY id`)).toEqual([{ body: "hello" }, { body: "for gamma" }]);
    expect(await count(source, `SELECT count(*) AS n FROM item`)).toBe(4);
    expect(await count(source, `SELECT count(*) AS n FROM project_group`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item`)).toBe(0);
  } finally {
    await done(source);
  }
}, 120_000);

test("archive refuses, deleting nothing, when the moved projects left their team after the export", async () => {
  const source = await db();
  try {
    await seed(source);
    const out = scratch();
    await exportMove(source.store, ["alpha", "beta"], out);
    await source.run(`UPDATE project SET group_name = NULL WHERE id IN ('alpha', 'beta')`);
    await source.run(`INSERT INTO role_message (team, role, from_actor, kind, body, created_at) VALUES ('crew', 'muse', 'owner', 'note', 'after the move', '${NOW}')`);

    await expect(archiveMove(source.store, join(out, "manifest.json"))).rejects.toThrow(/nothing was archived:\n {2}team crew moved with the export, but none of the moved projects is in it now/);
    expect(readFileSync(join(out, "report-archive.txt"), "utf8")).toContain("team crew moved with the export");
    expect(await source.run(`SELECT body FROM role_message ORDER BY id`)).toEqual([{ body: "hello" }, { body: "after the move" }]);
    expect(await count(source, `SELECT count(*) AS n FROM project_group`)).toBe(1);
    expect(await count(source, `SELECT count(*) AS n FROM archive_item`)).toBe(0);
  } finally {
    await done(source);
  }
}, 120_000);

test("planning detail follows its project and is archived on the source", async () => {
  const source = await db();
  const target = await db();
  try {
    await seed(source);
    await source.run(`INSERT INTO item (id, type, title, status, project_id, created_at, updated_at)
      VALUES ('p1', 'planning', 'Intake', 'open', 'alpha', '${NOW}', '${NOW}')`);
    await source.run(`INSERT INTO planning_detail (item_id, kind, initiative, release, key, blocking)
      VALUES ('p1', 'question', 'PRJ-14', 'R1', 'Q4', 1)`);
    const out = scratch();
    expect((await exportMove(source.store, ["alpha", "beta"], out)).ok).toBe(true);
    expect((await importMove(target.store, out)).ok).toBe(true);
    const expected = [{ item_id: "p1", initiative: "PRJ-14", key: "Q4", blocking: 1 }];
    expect(await target.run("SELECT item_id, initiative, key, blocking FROM planning_detail")).toEqual(expected);
    expect((await archiveMove(source.store, join(out, "manifest.json"))).ok).toBe(true);
    expect(await source.run("SELECT item_id, initiative, key, blocking FROM archive_planning_detail")).toEqual(expected);
    expect(await source.run("SELECT * FROM planning_detail")).toEqual([]);
  } finally {
    await done(source, target);
  }
}, 120_000);
