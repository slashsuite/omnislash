import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as readPgMigrations, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";

type Query = (sql: string) => Promise<unknown[]>;

async function verify<M extends { tag: string }>(
  query: Query, chain: M[], migrate: (steps: M[]) => void | Promise<void>,
) {
  const index = chain.findIndex(m => m.tag === "0052_project_solo");
  expect(chain[index - 1]?.tag).toBe("0051_cli_approval");
  await migrate(chain.slice(0, index));
  await query(`INSERT INTO initiative (key, seq, workspace, title, business, created_at) VALUES
    ('live', 1, 'live', 'Claims', 'Ops', '2026-12-01'), ('test', 1, 'test', 'Claims', 'Ops', '2026-12-01')`);
  await query(`INSERT INTO pack_revision (id, release_id, key, revision, record, author, at)
    VALUES ('rev', 'live/R1', 'plan', 1, '{}', 'author', '2026-12-01')`);
  await query(`INSERT INTO pack_review (revision_id, checked_by, at) VALUES ('rev', 'reviewer', '2026-12-02')`);

  await migrate(chain.slice(index, index + 1));
  expect(await query("SELECT solo FROM pack_review WHERE revision_id = 'rev'")).toEqual([{ solo: 0 }]);

  const enable = (id: string, project: string) =>
    query(`INSERT INTO project_solo (id, initiative_key, person, enabled_by, enabled_at, reason)
      VALUES ('${id}', '${project}', '${id}', 'admin', '2026-12-03', 'cover')`);
  await enable("first", "live");
  await enable("other", "test");
  await expect(enable("second", "live")).rejects.toThrow(/unique/i);
  await expect(enable("unknown", "missing")).rejects.toThrow(/foreign key/i);
  await query("UPDATE project_solo SET ended_at = '2026-12-04' WHERE id = 'first'");
  await enable("second", "live");
  expect(await query("SELECT id, ended_at FROM project_solo WHERE initiative_key = 'live' ORDER BY id")).toEqual([
    { id: "first", ended_at: "2026-12-04" },
    { id: "second", ended_at: null },
  ]);
}

describe("Project solo migration", () => {
  test("sqlite defaults old reviews to zero and allows one open period per project", async () => {
    const db = new Database(freshDbPath(), { create: true });
    try {
      db.exec("PRAGMA foreign_keys = ON");
      await verify(async sql => db.query(sql).all(), readMigrations(), steps => applyMigrations(db, steps));
    } finally {
      db.close();
    }
  });

  test("postgres defaults old reviews to zero and allows one open period per project", async () => {
    const db = await freshPgDatabase({ empty: true });
    try {
      await verify(async sql => await db.sql.unsafe(sql), readPgMigrations(), steps => runMigrations(db.sql, steps));
    } finally {
      await db.drop();
    }
  }, spawnBudget(3));
});
