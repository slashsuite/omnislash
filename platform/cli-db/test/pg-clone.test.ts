import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SQL } from "bun";
import { dbClone, type CloneDeps } from "../../../apps/cli/src/commands/db-clone.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const dir = join(import.meta.dir, "../../../ops/postgres");
const script = join(dir, "clone.sh");

test("portable profile resolves its sibling and protects shared targets without transport", async () => {
	const transport = (): never => { throw new Error("unexpected transport"); };
	const deps: CloneDeps = {
		env: { OB_DB_CLONE_FILE: join(dir, "db-clone.example.json") },
		readFile: path => readFileSync(path, "utf8"),
		realDir: dirname, hasPct: () => false, capture: transport, stream: transport, log: () => {},
	};
	const dry = (target?: string) => dbClone({
		mode: "human", args: ["clone"], flags: { "dry-run": true, target } as never,
	}, deps);
	await dry();
	await expect(dry("example_shared")).rejects.toThrow("protected");
});

test.if(process.platform === "linux")("private verified refresh preserves data, grants and rollback across failures", async () => {
	const db = await freshPgDatabase({ empty: true });
	const home = mkdtempSync(join(tmpdir(), "clone-"));
	const target = "copy_" + db.name.slice(-16);
	const role = target + "_login";
	const other = target + "_other";
	const policy = join(home, ".config/ob/clone.allow");
	const env = {
		PATH: process.env.PATH, HOME: home, PGHOST: db.options.path, PGPORT: "5432",
		PGUSER: "ob", PGPASSFILE: "/dev/null", OBPG_DB: db.name, OBPG_DEV_DB: target, OBPG_GRANT_ROLE: role,
	};
	expect(env.PGHOST).toStartWith("/");
	function clone(extra: Record<string, string> = {}) {
		const result = Bun.spawnSync(["bash", script], { env: { ...env, ...extra }, stderr: "pipe" });
		return result.exitCode === 0 ? "ok" : result.stderr.toString();
	}
	function query(database: string, user: string, statement: string) {
		const result = Bun.spawnSync(["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-d", database, "-c", statement],
			{ env: { ...env, PGUSER: user }, stdout: "pipe", stderr: "pipe" });
		return result.exitCode === 0 ? result.stdout.toString().trim() : result.stderr.toString();
	}
	const admin = (statement: string) => query("postgres", "ob", statement);
	const marker = "select string_agg(value, ',' order by id) from public.marker";
	try {
		expect(admin(`CREATE ROLE ${role} LOGIN`)).toBe("");
		await db.sql.unsafe(`create table marker (id serial primary key, value text);
			insert into marker(value) values ('source')`);
		expect(clone()).toContain("clone.allow");
		mkdirSync(dirname(policy), { recursive: true });
		writeFileSync(policy, `${db.name} other\n`, { mode: 0o600 });
		expect(clone()).toContain("not approved");
		writeFileSync(policy, `${db.name} ${target}\n`);
		expect(clone()).toContain("unsafe grant");
		expect(admin(`REVOKE CONNECT ON DATABASE ${db.name} FROM PUBLIC`)).toBe("");
		expect(clone()).toBe("ok");
		expect(query(target, role, "insert into marker(value) values ('personal') returning id")).toBe("2");
		const previous = () => {
			expect(query(target, role, marker)).toBe("source,personal");
			expect(query(db.name, "ob", marker)).toBe("source");
			expect(query(db.name, "ob", "select last_value from marker_id_seq")).toBe("1");
			expect(query(db.name, role, marker)).toContain("permission denied");
			expect(admin(`select has_database_privilege('public','${target}','CONNECT')`)).toBe("f");
		};
		previous();
		for (const key of ["OBPG_DB", "OBPG_DEV_DB", "OBPG_GRANT_ROLE"]) {
			for (const value of ["", "bad-name", "postgres", "x_old", "x".repeat(64)]) {
				expect(clone({ [key]: value })).toMatch(/identifier/);
			}
		}
		expect(clone({ OBPG_DEV_DB: "x".repeat(55) })).toContain("identifier");
		expect(clone({ OBPG_DEV_DB: db.name })).toContain("coincide");
		expect(clone({ PGHOST: "/tmp,localhost" })).toContain("socket");
		expect(admin(`GRANT pg_read_all_data TO ${role}`)).toBe("");
		expect(clone()).toContain("unsafe grant");
		expect(admin(`REVOKE pg_read_all_data FROM ${role}`)).toBe("");
		expect(admin(`CREATE ROLE ${other} LOGIN`)).toBe("");
		expect(admin(`GRANT ${role} TO ${other}`)).toBe("");
		expect(clone()).toContain("unsafe grant");
		previous();
		expect(admin(`REVOKE ${role} FROM ${other}`)).toBe("");
		expect(admin(`CREATE DATABASE ${target}_incoming`)).toBe("");
		expect(clone()).toContain("scratch");
		expect(admin(`DROP DATABASE ${target}_incoming`)).toBe("");
		const locked = Bun.spawnSync(["flock", policy + "." + target + ".lock", "bash", script],
			{ env, stderr: "pipe" });
		expect(locked.stderr.toString()).toContain("already running");
		previous();

		const wrapper = join(home, "pg_restore");
		const path = { PATH: home + ":" + env.PATH };
		writeFileSync(wrapper, "#!/bin/bash\nexit 1\n", { mode: 0o700 });
		expect(clone(path)).toContain("restore failed");
		for (const drift of ["delete from marker", "create table public.extra()"]) {
			writeFileSync(wrapper, `#!/bin/bash
"${Bun.which("pg_restore")}" "$@" || exit 1
psql -Xw -d ${target}_incoming -c "set search_path=public; ${drift}"
`);
			expect(clone(path)).toContain("verification failed");
			previous();
		}
		const session = new SQL({ ...db.options, database: target, username: role, max: 1 });
		try {
			await session`select 1`;
			expect(clone()).toContain("swap failed");
			previous();
		} finally {
			await session.end();
		}
		expect(clone()).toBe("ok");
		expect(query(target, role, marker)).toBe("source");
		expect(query(target, role, "insert into marker(value) values ('new') returning id")).toBe("2");
		expect(query(target + "_old", role, marker)).toContain("not currently accepting connections");
		expect(clone()).toContain("rollback");
		expect(admin(`ALTER DATABASE ${target}_old ALLOW_CONNECTIONS true`)).toBe("");
		expect(query(target + "_old", role, marker)).toBe("source,personal");
		expect(query(db.name, "ob", marker)).toBe("source");
	} finally {
		for (const suffix of ["", "_incoming", "_old"]) admin(`DROP DATABASE IF EXISTS ${target}${suffix}`);
		admin(`DROP ROLE IF EXISTS ${role}, ${other}`);
		await db.drop();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);
