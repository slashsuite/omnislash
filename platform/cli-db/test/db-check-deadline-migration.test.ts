import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as readPgMigrations, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";

type Query = (sql: string) => Promise<unknown[]>;

const seed = {
  initiative: `INSERT INTO initiative (key, seq, workspace, title, business, created_at) VALUES
    ('live', 1, 'live', 'Claims', 'Ops', '2026-12-01'), ('test', 1, 'test', 'Claims', 'Ops', '2026-12-01')`,
  initiative_release: `INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at) VALUES
    ('live/R1', 'live', 1, 3, 'active', '2026-12-01', '2026-12-03'),
    ('test/R1', 'test', 1, 3, 'active', '2026-12-01', '2026-12-03')`,
  signin_person: `INSERT INTO signin_person (id, google_sub, email, name, hd, created_at, last_signin_at)
    VALUES (1, 'sub', 'person@example.org', 'Person', 'example.org', '2026-12-01', '2026-12-02')`,
  scoping_record: "INSERT INTO scoping_record VALUES ('live/R1', 'fallback', 'plan', 1, '{}', 'person:1', '2026-12-03')",
};

async function verify<M extends { tag: string; when: number }>(
  query: Query, dialect: "sqlite" | "postgres", chain: M[], migrate: (steps: M[]) => void | Promise<void>,
) {
  const index = chain.findIndex(m => m.tag === "0050_check_deadline");
  expect(chain[index - 1]?.tag).toBe("0049_snapshot_signature");
  await migrate(chain.slice(0, index));
  for (const sql of Object.values(seed)) await query(sql);
  const existing = () => Promise.all(Object.keys(seed).map(table => query(`SELECT * FROM ${table} ORDER BY 1`)));
  const before = await existing();
  const remaining = chain.slice(index);
  await migrate(remaining);
  await migrate(remaining);
  expect(await existing()).toEqual(before);
  expect(await query("SELECT * FROM check_deadline")).toEqual([]);
  const columns = dialect === "sqlite"
    ? "SELECT name FROM pragma_table_info('check_deadline') ORDER BY cid"
    : `SELECT column_name AS name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'check_deadline' ORDER BY ordinal_position`;
  expect(await query(columns)).toEqual(
    ["release_id", "area", "check_id", "revision", "due_on", "person_id", "recorded_at"].map(name => ({ name })),
  );
  expect(await query(`SELECT 1 AS n FROM __drizzle_migrations WHERE created_at = ${remaining[0]!.when}`)).toEqual([{ n: 1 }]);

  const insert = (release: string, area: string, revision: number, due: string | null, person = 1) =>
    query(`INSERT INTO check_deadline VALUES ('${release}', '${area}', 'sponsor', ${revision},
      ${due === null ? "NULL" : `'${due}'`}, ${person}, '2026-12-04T10:00:00Z')`);
  const history = (release: string) => query(`SELECT area, revision, due_on FROM check_deadline
    WHERE release_id = '${release}' ORDER BY area, revision`);
  await insert("live/R1", "intake", 1, "2026-12-10");
  expect(await history("test/R1")).toEqual([]);
  await insert("test/R1", "intake", 1, "2026-12-11");
  await insert("live/R1", "scoping", 1, "2026-12-12");
  await insert("live/R1", "intake", 2, null);
  await expect(insert("live/R1", "intake", 1, null)).rejects.toThrow(/unique/i);
  await expect(insert("missing", "intake", 1, null)).rejects.toThrow(/foreign key/i);
  await expect(insert("live/R1", "intake", 3, null, 99)).rejects.toThrow(/foreign key/i);
  expect(await history("live/R1")).toEqual([
    { area: "intake", revision: 1, due_on: "2026-12-10" },
    { area: "intake", revision: 2, due_on: null },
    { area: "scoping", revision: 1, due_on: "2026-12-12" },
  ]);
  expect(await history("test/R1")).toEqual([{ area: "intake", revision: 1, due_on: "2026-12-11" }]);
}

describe("Check deadline migration", () => {
  test("sqlite preserves existing data and isolates deadline histories", async () => {
    const db = new Database(freshDbPath(), { create: true });
    try {
      db.exec("PRAGMA foreign_keys = ON");
      await verify(async sql => db.query(sql).all(), "sqlite", readMigrations(), steps => applyMigrations(db, steps));
    } finally {
      db.close();
    }
  });

  test("postgres preserves existing data and isolates deadline histories", async () => {
    const db = await freshPgDatabase({ empty: true });
    try {
      await verify(async sql => await db.sql.unsafe(sql), "postgres", readPgMigrations(), steps => runMigrations(db.sql, steps));
    } finally {
      await db.drop();
    }
  }, spawnBudget(3));
});
