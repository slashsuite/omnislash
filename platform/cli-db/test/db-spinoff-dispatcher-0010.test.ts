// The two dispatcher columns on spinoff are added by migration 0010 on both chains. A row written before it
// reads back with neither, which is how an owner's row from before routes exactly as it did.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMigrations, openDb, readMigrations } from "../../../apps/cli/src/db.ts";
import { type PgSql, readMigrations as readPgMigrations, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { timed } from "../../../apps/cli/test/pg/stall-observer.ts";
import { freshPgDatabase, observePgStall } from "../../../apps/cli/test/pg/harness.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";

const TAG = "0010_spinoff_dispatcher";
const PG_BUDGET = spawnBudget(3);

/** The chain up to, and not including, migration `tag`. */
function before<M extends { tag: string }>(chain: M[], tag: string): M[] {
  const at = chain.findIndex((m) => m.tag === tag);
  if (at < 0) throw new Error(`no migration ${tag}`);
  return chain.slice(0, at);
}

const INSERT = `INSERT INTO spinoff (ticket_ref, repo, branch, worktree, mode, brief, status, request_at)
  VALUES ('OS-1', '/r/omnislash', 'os-1', '/w/os-1', 'interactive', 'b', 'pending', '2026-12-01T00:00:00Z')`;

describe("migration 0010 adds the dispatcher columns", () => {
  test("sqlite: a row from before 0010 reads null in both", () => {
    const path = freshDbPath();
    const old = new Database(path, { create: true });
    applyMigrations(old, before(readMigrations(), TAG));
    const cols = (old.query("PRAGMA table_info(spinoff)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).not.toContain("dispatched_by");
    old.exec(INSERT);
    old.close();

    const db = openDb(path);
    try {
      expect(db.query("SELECT dispatched_by, dispatcher_thread_id FROM spinoff").all()).toEqual([{ dispatched_by: null, dispatcher_thread_id: null }]);
      const when = readMigrations().find((m) => m.tag === TAG)!.when;
      expect(db.query("SELECT 1 AS n FROM __drizzle_migrations WHERE created_at = ?").get(when)).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  test(
    "postgres: a row from before 0010 reads null in both",
    async () => {
      const finish = observePgStall();
      try {
        const db = await timed("fixture", () => freshPgDatabase({ empty: true }));
        try {
          await timed("prefix", () => runMigrations(entries(db.sql, "prefix"), before(readPgMigrations(), TAG)));
          await timed("insert", () => db.sql.unsafe(INSERT));
          await timed("chain", () => runMigrations(entries(db.sql, "chain")));
          await timed("assert", async () => {
            expect(await db.sql.unsafe("SELECT dispatched_by, dispatcher_thread_id FROM spinoff")).toEqual([{ dispatched_by: null, dispatcher_thread_id: null }]);
            const when = readPgMigrations().find((m) => m.tag === TAG)!.when;
            expect(((await db.sql.unsafe(`SELECT 1 AS n FROM "__drizzle_migrations" WHERE created_at = ${when}`)) as unknown[]).length).toBe(1);
          });
        } finally {
          await timed("cleanup", () => db.drop());
        }
      } finally {
        finish();
      }
    },
    PG_BUDGET,
  );
});

// Each journal entry opens one transaction, including entries already in the ledger.
// Forward the original callback and transaction intact. The pass still sees the entire chain.
function entries(sql: PgSql, pass: "prefix" | "chain"): PgSql {
  let ordinal = 0;
  return {
    unsafe: (query) => sql.unsafe(query),
    begin: (callback) => timed(pass, () => sql.begin(callback), ++ordinal),
  };
}
