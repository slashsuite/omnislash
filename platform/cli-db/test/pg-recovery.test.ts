import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture, pgDumpEnv } from "../../../apps/cli/src/db/capture.ts";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { getSecret, setSecret } from "../../../apps/cli/src/secrets.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase, type PgDatabase } from "../../../apps/cli/test/pg/harness.ts";

function connection(db: PgDatabase) {
	// Bun's URL parser requires a hostname after ob@. Keep both host forms on the socket.
	const url = db.url.replace("@/", `@${encodeURIComponent(db.options.path)}/`);
	const env = pgDumpEnv(url);
	expect(env).toEqual({ PGHOST: db.options.path, PGUSER: "ob", PGDATABASE: db.name });
	expect(env.PGHOST).toStartWith("/");
	return { url, env };
}

function run(cmd: string[], env: Record<string, string>) {
	const result = Bun.spawnSync(cmd, {
		env: { PATH: process.env.PATH, PGPORT: "5432", PGPASSFILE: "/dev/null", ...env },
		stdout: "ignore",
		stderr: "pipe",
	});
	return { ok: result.exitCode === 0, stderr: result.stderr.toString() };
}

function restore(db: PgDatabase, file: string) {
	return run([
		"pg_restore", "--no-password", "--exit-on-error", "--single-transaction", "--dbname", db.name, file,
	], connection(db).env);
}

function migrate(db: PgDatabase) {
	return openStore({ kind: "postgres", connection: { ...db.options } });
}

async function snapshot({ sql }: PgDatabase) {
	return {
		counts: await sql`select (select count(*) from item) as items, (select count(*) from secret) as secrets`,
		items: await sql`select id, title, body, status from item order by id`,
		ledger: await sql`select * from __drizzle_migrations order by id`,
	};
}

test("custom dump restores data, migration history and encrypted secrets atomically", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pg-recovery-"));
	const dest = join(dir, "fixture.dump");
	const databases: PgDatabase[] = [];
	async function empty() {
		const db = await freshPgDatabase({ empty: true });
		databases.push(db);
		return db;
	}
	try {
		const source = await empty();
		console.info("Recovery server", (await source.sql`show server_version`)[0].server_version);
		const key = randomBytes(32);
		const value = crypto.randomUUID();
		const store = await migrate(source);
		try {
			await createItem(store, { type: "task", title: "First fixture", body: "Ready for recovery" });
			await createItem(store, { type: "task", title: "Second fixture" });
			await setSecret(store, "fixture", value, key);
		} finally {
			await store.close();
		}
		const expected = await snapshot(source);
		expect(expected.items).toHaveLength(2);
		expect(expected.ledger.length).toBeGreaterThan(0);
		capture({ url: connection(source).url, dest, spawn: run });

		const target = await empty();
		expect(restore(target, dest).ok).toBe(true);
		expect(await snapshot(target)).toEqual(expected);
		for (let pass = 0; pass < 2; pass++) {
			const restored = await migrate(target);
			try {
				expect(await snapshot(target)).toEqual(expected);
				expect((await getSecret(restored, "fixture", key)) === value).toBe(true);
				await expect(getSecret(restored, "fixture", randomBytes(32))).rejects.toThrow();
			} finally {
				await restored.close();
			}
		}

		// Leave the directory of contents readable, but cut into the final data block.
		truncateSync(dest, statSync(dest).size - 16);
		expect(run(["pg_restore", "--list", dest], connection(source).env).ok).toBe(true);
		const rejected = await empty();
		const failure = restore(rejected, dest);
		expect(failure.ok).toBe(false);
		expect(failure.stderr).toMatch(/end of file|could not read|decompress/i);
		expect(await rejected.sql`select relname from pg_class where relnamespace = 'public'::regnamespace`).toHaveLength(0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
		await Promise.all(databases.map((db) => db.drop()));
	}
}, spawnBudget(6));
