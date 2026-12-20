import { SQL } from "bun";
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { addTeam, getTeam } from "../../../apps/cli/src/team.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

test("bootstrap confines migrations to a fresh dedicated database", async () => {
  const db = await freshPgDatabase({ empty: true });
  const admin = new SQL({ ...db.options, database: "postgres" });
  const app = `app_${db.name}`;
  const other = `other_${db.name}`;
  const script = `${import.meta.dir}/../../../ops/postgres/bootstrap.sql`;
  function psql(username: string, ...args: string[]) {
    return Bun.spawnSync(["psql", "-X", "-w", "-h", db.options.path, "-U", username, "-d", db.name, ...args], {
      env: { PATH: process.env.PATH, LC_ALL: "C" },
    });
  }
  function bootstrap(role = app, expected = db.name) {
    return psql(db.options.username, "-v", `expected_db=${expected}`, "-v", `app_role=${role}`, "-f", script);
  }
  const snapshot = () => db.sql`
    SELECT datacl::text, nspacl::text, ARRAY(SELECT extname FROM pg_extension ORDER BY extname) AS extensions
    FROM pg_database, pg_namespace WHERE datname = current_database() AND nspname = 'public'`;
  try {
    await admin.unsafe(`CREATE ROLE ${app} LOGIN`);
    await admin.unsafe(`CREATE ROLE ${other} LOGIN`);
    await admin.unsafe(`GRANT pg_read_all_data TO ${other}`);
    const initial = await snapshot();
    async function refused(result: ReturnType<typeof bootstrap>, reason: string) {
      expect(result.exitCode).toBe(3);
      expect(result.stderr.toString()).toContain(reason);
      expect(await snapshot()).toEqual(initial);
    }
    await refused(bootstrap(app, "wrong"), "unexpected or protected database");
    await refused(bootstrap(app, `${db.name}"`), "unexpected or protected database");
    for (const role of [db.options.username, other, "missing", `${app}'; COMMIT; --`]) {
      await refused(bootstrap(role), "expected a pre-created restricted login");
    }
    await refused(psql(db.options.username, "-f", script), "syntax error");
    await admin.unsafe(`REVOKE pg_read_all_data FROM ${other}`);
    await admin.unsafe(`GRANT ${app} TO ${other}`);
    await refused(bootstrap(), "expected a pre-created restricted login");
    await admin.unsafe(`REVOKE ${app} FROM ${other}`);
    await db.sql.unsafe(`GRANT CONNECT ON DATABASE ${db.name} TO ${other}`);
    const shared = await snapshot();
    expect(bootstrap().stderr.toString()).toContain("unexpected database or schema grants");
    expect(await snapshot()).toEqual(shared);
    await db.sql.unsafe(`REVOKE CONNECT ON DATABASE ${db.name} FROM ${other}`);
    await db.sql`CREATE TABLE unrelated (id integer)`;
    const populated = await snapshot();
    expect(bootstrap().stderr.toString()).toContain("empty dedicated database");
    expect(await snapshot()).toEqual(populated);
    await db.sql`DROP TABLE unrelated`;

    for (let i = 0; i < 2; i++) {
      const result = bootstrap();
      expect(result.exitCode, result.stderr.toString()).toBe(0);
    }
    expect(psql(other, "-c", "SELECT 1").stderr.toString()).toContain("permission denied for database");
    const [rights] = await db.sql`
      SELECT has_database_privilege(rolname, current_database(), 'CONNECT') AS connect,
             has_database_privilege(rolname, current_database(), 'CREATE,TEMP') AS extra,
             has_schema_privilege(rolname, 'public', 'USAGE') AS usage,
             has_schema_privilege(rolname, 'public', 'CREATE') AS make,
             rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS elevated
      FROM pg_roles WHERE rolname = ${app}`;
    expect(rights).toEqual({ connect: true, extra: false, usage: true, make: true, elevated: false });
    expect(await db.sql`
      SELECT FROM pg_database d, pg_namespace n, aclexplode(d.datacl || n.nspacl) a
      WHERE d.datname = current_database() AND n.nspname = 'public' AND a.grantee = 0`).toHaveLength(0);

    for (let i = 0; i < 2; i++) {
      const store = await openStore({ kind: "postgres", connection: { ...db.options, username: app }, migrate: true });
      try {
        if (!i) await addTeam(store, { name: "alpha" });
        expect((await getTeam(store, "alpha"))?.name).toBe("alpha");
      } finally {
        await store.close();
      }
    }
    const migrated = await snapshot();
    expect(bootstrap().stderr.toString()).toContain("empty dedicated database");
    expect(await snapshot()).toEqual(migrated);
  } finally {
    await db.drop();
    try {
      await admin.unsafe(`DROP ROLE IF EXISTS ${app}, ${other}`);
    } finally {
      await admin.end();
    }
  }
}, 30_000);
