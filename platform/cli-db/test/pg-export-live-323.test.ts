import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQL } from "bun";
import { openDb } from "../../../apps/cli/src/db.ts";
import { type ExportReport, type PgClient, runExport } from "../../../apps/cli/src/pgexport.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";

// ob 323, the same exporter against a REAL Postgres carrying the REAL ob 321 baseline, with the source
// built by the REAL SQLite migration chain. This is the rehearsal the ob 326 cutover is judged against.
//
// It runs in the ordinary gate rather than behind an environment variable, because ob 325's harness puts
// an embedded Postgres 17 in reach with no server to point at and nothing to install: `leaseRealPgDb`
// hands back a database no other running test shares, inside a throwaway cluster, emptied again when the
// test ends (OB-2022: a pooled copy of a migrated template, no longer one built per test).
// So everything below is proof about a real server, produced offline, with no live instance in reach.
//
// A lease per TEST rather than per file, because the harness releases a lease after every test; each
// test therefore starts from the empty baseline and does its own load, which also makes them independent.

const OPTIONS = {
	sourcePath: "/fixture",
	dryRun: false,
	verifyOnly: false,
	truncate: false,
	allowMissingTargetTables: false,
	allowMissingTargetColumns: false,
};

/** The same seam the command wires to Bun's client, over the harness's connection. */
function client(sql: SQL): PgClient {
	return {
		async query(statement: string, params: unknown[] = []) {
			const rows = await sql.unsafe(statement, params);
			return (rows ?? []) as unknown as Record<string, unknown>[];
		},
	};
}

describe("the export against a real Postgres 17 (323)", () => {
	let pg: PgClient;
	let sourcePath: string;

	beforeAll(() => {
		sourcePath = join(mkdtempSync(join(tmpdir(), "ob323-live-")), "source.sqlite");
		const db = openDb(sourcePath, { create: true });
		const now = "2026-08-18 01:00:00";
		db.run(`INSERT INTO project (id, name, kind, created_at) VALUES ('side', 'Side work', 'side', ?)`, [now]);
		db.run(`INSERT INTO project (id, name, kind, created_at) VALUES ('home', 'Home', 'home', ?)`, [now]);
		db.run(
			`INSERT INTO item (id, type, title, body, status, project_id, priority, created_at, updated_at) VALUES
			 ('a', 'task', 'first', '', 'open', 'side', 1, ?, ?),
			 ('b', 'task', 'unicode ✈ 日本語 😀', NULL, 'open', 'home', NULL, ?, ?),
			 ('c', 'task', 'large', ?, 'done', NULL, 3, ?, ?)`,
			[now, now, now, now, "x".repeat(500000), now, now],
		);
		db.run(`INSERT INTO project_group (name, created_at) VALUES ('crew', ?)`, [now]);
		db.run(`INSERT INTO pending_dependency_release (team,target,source,project,close_occurrence,queue_at)
			VALUES ('crew','a','c','side','private',?)`, [now]);
		db.run(`INSERT INTO role_message (id, team, role, from_actor, kind, body, created_at, stale_occurrence)
			VALUES (77, 'crew', 'architect', 'tick', 'message', 'held', ?, 'private')`, [now]);
		db.run(`INSERT INTO archive_role_message (body, archived_at, stale_occurrence) VALUES ('old', ?, 'private')`, [now]);
		// Ids well past 1, so a sequence that was not re-set collides on the very next insert.
		db.run(`INSERT INTO tag (id, name) VALUES (7, 'alpha'), (4100, 'omega')`);
		db.run(`INSERT INTO item_tag (item_id, tag_id) VALUES ('a', 7), ('b', 4100)`);
		db.run(
			`INSERT INTO person (id, real_name, role, notes, created_at, updated_at) VALUES (91, 'Ada', NULL, '', ?, ?)`,
			[now, now],
		);
		db.run(
			`INSERT INTO event (id, ts, source, type, item_id, payload) VALUES (5000, ?, 'test', 'created', 'a', '{"k":"v ✈"}')`,
			[now],
		);
		db.run(`INSERT INTO signin_person (id, google_sub, email, name, hd, created_at, last_signin_at)
			VALUES (42, 'legacy', 'a@example.test', 'Ada', 'example.test', ?, ?)`, [now, now]);
		db.run(`INSERT INTO signin_identity (issuer, subject, person_id, verified_email, verified_at, revoked_at)
			VALUES ('https://issuer.test', 'active', 42, 'a@example.test', ?, NULL),
			       ('https://issuer.test', 'retired', 42, 'a@example.test', ?, ?)`, [now, now, "2026-08-19 01:00:00"]);
		db.run(`INSERT INTO signin_identity VALUES
			('https://accounts.google.com', 'current', 42, 'a@example.test', ?, NULL),
			('https://accounts.google.com', 'revoked', 42, 'a@example.test', ?, NULL),
			('https://accounts.google.com', 'disabled', 42, 'a@example.test', ?, NULL)`, [now, now, now]);
		db.run(`INSERT INTO organization VALUES ('one', 'Team'), ('two', 'Team')`);
		db.run(`INSERT INTO work_identity SELECT issuer, subject, person_id, ?, NULL FROM signin_identity
			WHERE issuer = 'https://accounts.google.com'`, [now]);
		db.run(`INSERT INTO organization_membership VALUES
			('past', 'one', 42, 'https://accounts.google.com', 'disabled', ?, '2026-08-19 02:00:00'),
			('current', 'one', 42, 'https://accounts.google.com', 'current', '2026-08-20 01:00:00', NULL),
			('retained', 'two', 42, 'https://accounts.google.com', 'revoked', ?, NULL)`, [now, now]);
		db.run("UPDATE work_identity SET disabled_at = '2026-08-21 01:00:00' WHERE subject = 'disabled'");
		db.run("UPDATE signin_identity SET revoked_at = '2026-08-22 01:00:00' WHERE subject = 'revoked'");
		db.run("INSERT INTO initiative (key, seq, title, business, created_at) VALUES ('demo', 1, 'Demo', 'Demo', ?)", [now]);
		db.run(`INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at)
			VALUES ('release', 'demo', 1, 1, 'active', ?, ?)`, [now, now]);
		db.run(`INSERT INTO release_intake (release_id, problem, who_today, volume, success, safe_example,
			requested_by, revision, updated_by, updated_at) VALUES ('release','work','team','daily','done','demo','Ada',2,'Ada',?)`, [now]);
		const at = "2026-08-19T01:00:00.000Z";
		db.run(`INSERT INTO discovery_decision VALUES
			('release',3,2,42,?,'intake','withdrawn','scope changed',NULL,NULL,NULL),
			('release',1,1,42,?,'intake','no','anonymous',NULL,NULL,NULL),
			('release',2,2,42,?,'intake','yes',NULL,'names','routing','["POP-14", "POP-1"]')`, [at, at, at]);
		db.close();
	});

	let first = true;
	beforeEach(async () => {
		// No migration ledger: the exporter's target is a database `ob` has never opened (OB-2022).
		const observe = first ? "export" : undefined;
		first = false;
		const database = await leaseRealPgDb({ ledger: false, observe });
		pg = client(database.sql);
		// A pooled copy of a template holding the real 321 baseline plus its forward migrations (OB-2022),
		// applied exactly as the server ships the chain, one statement per chunk (the ob 223 rule). This is also the first time it has met Postgres 17: 321
		// was verified against 16, and the server the cutover targets runs 17.11. The full chain (not the
		// bare 0000 baseline) matters because the SQLite source the exporter reads is also fully migrated,
		// so the target must carry every column the source verifies — including the engine pickup.
	}, 120_000);

	async function load(overrides: Partial<typeof OPTIONS> = {}): Promise<ExportReport> {
		const db = openDb(sourcePath);
		try {
			return await runExport({ db, pg, options: { ...OPTIONS, sourcePath, ...overrides } });
		} finally {
			db.close();
		}
	}

	test("the 321 baseline applies to Postgres 17, which is the version the server actually runs", async () => {
		const version = await pg.query("SELECT current_setting('server_version') AS v");
		expect(String(version[0]!.v).startsWith("17.")).toBe(true);
		const tables = await pg.query(
			`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
		);
		expect(tables[0]!.n).toBe(134);
	}, 60_000);

	test("every one of the 133 ported tables is planned, loaded and verified on both sides", async () => {
		const report = await load();
		expect(report.failures).toEqual([]);
		expect(report.ok).toBe(true);
		expect(report.tables).toHaveLength(133);
		for (const table of report.tables) {
			expect({ table: table.table, rows: table.sourceRows, hash: table.sourceHash }).toEqual({
				table: table.table,
				rows: table.targetRows!,
				hash: table.targetHash!,
			});
		}
		const byName = new Map(report.tables.map((t) => [t.table, t]));
		expect(byName.get("discovery_decision")).toMatchObject({ sourceRows: 3, targetRows: 3 });
		const history = "SELECT * FROM discovery_decision ORDER BY version";
		const source = openDb(sourcePath);
		try {
			expect(await pg.query(history)).toEqual(source.query<Record<string, unknown>, []>(history).all());
		} finally {
			source.close();
		}
		expect(byName.get("signin_identity")!.targetRows).toBe(5);
		expect(await pg.query(`SELECT subject, person_id, google_sub, revoked_at FROM signin_identity
			JOIN signin_person ON person_id = id WHERE issuer = 'https://issuer.test' ORDER BY subject`)).toEqual([
			{ subject: "active", person_id: 42, google_sub: "legacy", revoked_at: null },
			{ subject: "retired", person_id: 42, google_sub: "legacy", revoked_at: "2026-08-19 01:00:00" },
		]);
		expect(byName.get("item")!.targetRows).toBe(3);
		expect(byName.get("project")!.targetRows).toBe(2);
		expect(byName.get("item_tag")!.targetRows).toBe(2);
		// The seam, measured against the real chain rather than asserted: 94 SQLite tables, 62 ported (ob 1638 dropped the 8 Cue tables), 32
		// skipped (5 fts5 tables, their 25 shadow tables, sqlite_sequence and __drizzle_migrations).
		expect(report.expectedSkips).toHaveLength(32);
		expect(report.unexpectedSkips).toEqual([]);
	}, 60_000);

	test("history survives replay and inactive parents still reject enrollment", async () => {
		expect((await load()).ok).toBe(true);
		expect((await load({ verifyOnly: true })).ok).toBe(true);
		expect(await pg.query(`SELECT id, removed_at, disabled_at, revoked_at FROM organization_membership
			JOIN work_identity USING (issuer, subject, person_id)
			JOIN signin_identity USING (issuer, subject, person_id) ORDER BY id`)).toEqual([
			{ id: "current", removed_at: null, disabled_at: null, revoked_at: null },
			{ id: "past", removed_at: "2026-08-19 02:00:00", disabled_at: "2026-08-21 01:00:00", revoked_at: null },
			{ id: "retained", removed_at: null, disabled_at: null, revoked_at: "2026-08-22 01:00:00" },
		]);
		await pg.query("INSERT INTO organization VALUES ('new', 'Team')");
		for (const subject of ["disabled", "revoked"]) {
			await expect(pg.query(`INSERT INTO organization_membership VALUES
				('next', 'new', 42, 'https://accounts.google.com', $1, '2026-08-23', NULL)`, [subject])).rejects.toThrow(/active/);
		}
	}, 60_000);

	test("a missed final restoration rolls back the entire transfer", async () => {
		const target = pg;
		pg = { async query(statement, params) {
			if (statement.toLowerCase().startsWith('update "signin_identity"')) return [];
			return target.query(statement, params);
		} };
		await expect(load()).rejects.toThrow(/Failed to restore signin_identity.revoked_at/);
		for (const table of ["discovery_decision", "release_intake", "item", "signin_person", "signin_identity", "organization", "work_identity", "organization_membership"]) {
			expect(await target.query(`SELECT * FROM ${table}`)).toEqual([]);
		}
	}, 60_000);

	test("the values themselves survive a real round trip, including the awkward ones", async () => {
		await load();
		const rows = await pg.query(`SELECT id, title, body, priority FROM item ORDER BY id`);
		expect(rows[0]).toMatchObject({ id: "a", title: "first", body: "", priority: 1 });
		expect(rows[1]).toMatchObject({ id: "b", title: "unicode ✈ 日本語 😀", body: null, priority: null });
		expect(String((rows[2] as { body: string }).body)).toHaveLength(500000);
		const events = await pg.query(`SELECT payload FROM event WHERE id = 5000`);
		expect(events[0]!.payload).toBe('{"k":"v ✈"}');
	}, 60_000);

	test("copy and verification exclude pending authority from live and archived mail", async () => {
		expect((await load()).ok).toBe(true);
		expect(await pg.query("SELECT * FROM pending_dependency_release")).toEqual([]);
		expect(await pg.query("SELECT id, body, stale_occurrence FROM role_message")).toEqual([{ id: 77, body: "held", stale_occurrence: null }]);
		expect(await pg.query("SELECT body, stale_occurrence FROM archive_role_message")).toEqual([{ body: "old", stale_occurrence: null }]);
		expect((await load({ verifyOnly: true })).ok).toBe(true);
		await pg.query("UPDATE role_message SET body = 'changed'");
		expect((await load({ verifyOnly: true })).ok).toBe(false);
	}, 60_000);

	test("the foreign keys still resolve, which is why the ids were inserted rather than regenerated", async () => {
		await load();
		const joined = await pg.query(
			`SELECT i.id AS item_id, t.name AS tag FROM item_tag it
			 JOIN item i ON i.id = it.item_id JOIN tag t ON t.id = it.tag_id ORDER BY i.id`,
		);
		expect(joined).toEqual([
			{ item_id: "a", tag: "alpha" },
			{ item_id: "b", tag: "omega" },
		]);
	}, 60_000);

	test("THE 321 OBLIGATION: every identity sequence clears the ids that were inserted", async () => {
		await load();
		const identities = await pg.query(
			`SELECT c.relname AS table_name, a.attname AS column_name,
			        pg_get_serial_sequence(c.relname, a.attname) AS seq
			 FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
			 WHERE n.nspname = 'public' AND c.relkind = 'r'
			   AND pg_get_serial_sequence(c.relname, a.attname) IS NOT NULL`,
		);
		expect(identities).toHaveLength(27);
		const collisions: string[] = [];
		for (const row of identities) {
			const table = String(row.table_name);
			const column = String(row.column_name);
			const state = await pg.query(`SELECT last_value, is_called FROM ${String(row.seq)}`);
			const last = Number(state[0]!.last_value);
			const next = state[0]!.is_called === true ? last + 1 : last;
			const max = await pg.query(`SELECT coalesce(max("${column}"), 0)::bigint AS m FROM "${table}"`);
			if (next <= Number(max[0]!.m)) collisions.push(`${table}.${column} would hand out ${next}`);
		}
		expect(collisions).toEqual([]);
	}, 60_000);

	test("and the next real insert therefore gets a fresh id rather than colliding", async () => {
		// tag already holds 4100. Postgres itself decides the id here; nothing supplies one, which is
		// exactly the shape of the first `ob add` after the cutover.
		await load();
		const inserted = await pg.query(`INSERT INTO tag (name) VALUES ('proof') RETURNING id`);
		expect(Number(inserted[0]!.id)).toBeGreaterThan(4100);
	}, 60_000);

	test("a second run against the loaded target refuses, and --truncate reloads it without doubling", async () => {
		await load();
		await expect(load()).rejects.toThrow(/already holds rows/);
		const again = await load({ truncate: true });
		expect(again.ok).toBe(true);
		expect(again.truncated).toBe(true);
		const counted = await pg.query(`SELECT count(*)::int AS n FROM item`);
		expect(counted[0]!.n).toBe(3);
		// Re-set again after the reload: RESTART IDENTITY had put every sequence back to 1.
		expect(again.sequences.filter((s) => !s.ok)).toEqual([]);
	}, 60_000);

	test("verify-only re-reads a target it did not load and agrees with it", async () => {
		await load();
		const report = await load({ verifyOnly: true });
		expect(report.mode).toBe("verify-only");
		expect(report.ok).toBe(true);
		expect(report.failures).toEqual([]);
	}, 60_000);

	test("verify-only catches a single changed character, which a row count never would", async () => {
		await load();
		await pg.query(`UPDATE item SET title = 'firsT' WHERE id = 'a'`);
		const report = await load({ verifyOnly: true });
		expect(report.ok).toBe(false);
		const item = report.tables.find((t) => t.table === "item")!;
		expect(item.sourceRows).toBe(item.targetRows!);
		expect(item.sourceHash).not.toBe(item.targetHash!);
		expect(report.failures.join(" ")).toContain("item:");
	}, 60_000);

	test("a dry run against a real target reads everything and leaves it empty", async () => {
		const report = await load({ dryRun: true });
		expect(report.ok).toBe(true);
		expect(report.tables).toHaveLength(133);
		const counted = await pg.query(`SELECT count(*)::int AS n FROM item`);
		expect(counted[0]!.n).toBe(0);
	}, 60_000);
});
