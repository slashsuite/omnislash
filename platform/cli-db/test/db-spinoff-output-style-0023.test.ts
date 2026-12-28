// Migration 0023 adds nullable output_style on spinoff and archive_spinoff on both SQLite and Postgres.
// Rows written before 0023 read null in output_style.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMigrations, openDb, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as readPgMigrations, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";

const TAG = "0023_spinoff_output_style";
const PG_BUDGET = spawnBudget(3);

function before<M extends { tag: string }>(chain: M[], tag: string): M[] {
  const at = chain.findIndex((m) => m.tag === tag);
  if (at < 0) throw new Error(`no migration ${tag}`);
  return chain.slice(0, at);
}

const INSERT = `INSERT INTO spinoff (ticket_ref, repo, branch, worktree, mode, brief, status, request_at)
  VALUES ('APP-1', '/r/acme', 'app-1', '/w/app-1', 'interactive', 'b', 'pending', '2026-12-16T00:00:00Z')`;

describe("migration 0023 adds output_style to spinoff and archive_spinoff", () => {
  test("sqlite: pre-0023 row reads null and archive_spinoff gains output_style", () => {
    const path = freshDbPath();
    const old = new Database(path, { create: true });
    applyMigrations(old, before(readMigrations(), TAG));
    const spinoffCols = (old.query("PRAGMA table_info(spinoff)").all() as { name: string }[]).map((c) => c.name);
    const archiveCols = (old.query("PRAGMA table_info(archive_spinoff)").all() as { name: string }[]).map((c) => c.name);
    expect(spinoffCols).not.toContain("output_style");
    expect(archiveCols).not.toContain("output_style");
    old.exec(INSERT);
    old.close();

    const db = openDb(path);
    try {
      expect(db.query("SELECT output_style FROM spinoff").all()).toEqual([{ output_style: null }]);
      const afterArchive = (db.query("PRAGMA table_info(archive_spinoff)").all() as { name: string }[]).map((c) => c.name);
      expect(afterArchive).toContain("output_style");
      const when = readMigrations().find((m) => m.tag === TAG)!.when;
      expect(db.query("SELECT 1 AS n FROM __drizzle_migrations WHERE created_at = ?").get(when)).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  test(
    "postgres: pre-0023 row reads null and archive_spinoff gains output_style",
    async () => {
      const db = await freshPgDatabase({ empty: true });
      try {
        await runMigrations(db.sql, before(readPgMigrations(), TAG));
        await db.sql.unsafe(INSERT);
        await runMigrations(db.sql);
        expect(await db.sql.unsafe("SELECT output_style FROM spinoff")).toEqual([{ output_style: null }]);
        const cols = (await db.sql.unsafe(
          "SELECT column_name FROM information_schema.columns WHERE table_name = 'archive_spinoff' AND column_name = 'output_style'",
        )) as Array<{ column_name: string }>;
        expect(cols).toEqual([{ column_name: "output_style" }]);
        const when = readPgMigrations().find((m) => m.tag === TAG)!.when;
        expect(((await db.sql.unsafe(`SELECT 1 AS n FROM "__drizzle_migrations" WHERE created_at = ${when}`)) as unknown[]).length).toBe(1);
      } finally {
        await db.drop();
      }
    },
    PG_BUDGET,
  );
});
