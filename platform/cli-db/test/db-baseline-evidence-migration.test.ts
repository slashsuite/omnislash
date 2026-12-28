import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMigrations, openDb, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as readPgMigrations, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";

type Query = (sql: string) => Promise<unknown[]>;
const seed = {
  initiative: "INSERT INTO initiative (key, seq, title, business, created_at) VALUES ('PRJ-14', 14, 'Claims', 'Ops', '2026-12-01')",
  initiative_release: `INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at)
    VALUES ('PRJ-14/R1', 'PRJ-14', 1, 2, 'active', '2026-12-01', '2026-12-03')`,
  process_revision: "INSERT INTO process_revision VALUES ('PRJ-14/R1', 4, 3, '{}', 'person:1', '2026-12-05')",
  staff_record: "INSERT INTO staff_record VALUES ('PRJ-14/R1', 'SR-1', 2, '{}')",
};

async function existingRows(query: Query) {
  return Promise.all(Object.keys(seed).map(table => query(`SELECT * FROM ${table}`)));
}

function split<M extends { tag: string }>(chain: M[]) {
  const index = chain.findIndex(m => m.tag.endsWith("_baseline_evidence"));
  return { before: index < 0 ? chain : chain.slice(0, index), migration: chain[index] };
}

async function verify(query: Query, dialect: "sqlite" | "postgres", when: number | undefined) {
  const columns = {
    baseline_revision: ["release_id", "revision", "evidence", "recorded_by", "recorded_at"],
    baseline_signature: ["release_id", "revision", "role", "process_revision", "map_revision", "staff_revision", "signed_by", "signed_at"],
  };
  for (const [table, names] of Object.entries(columns)) {
    expect(await query(`SELECT * FROM ${table}`)).toEqual([]);
    const sql = dialect === "sqlite"
      ? `SELECT name FROM pragma_table_info('${table}') ORDER BY cid`
      : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`;
    expect(await query(sql)).toEqual(names.map(name => ({ name })));
  }
  expect(when).toBeDefined();
  expect(await query(`SELECT 1 AS n FROM __drizzle_migrations WHERE created_at = ${when}`)).toEqual([{ n: 1 }]);

  const revision = (release: string, version: number) => `INSERT INTO baseline_revision VALUES
    ('${release}', ${version}, '{"method":"Timing","sample":"60 cases","source":"Log","measuredBy":"Ops","firstCollectionOn":"2026-12-08"}', 'person:1', '2026-12-19')`;
  const sign = (release: string, role: string, signer: number) => `INSERT INTO baseline_signature VALUES
    ('${release}', 1, '${role}', 3, 4, 2, 'person:${signer}', '2026-12-19')`;
  await query(revision("PRJ-14/R1", 1));
  await query(revision("PRJ-14/R1", 2));
  await query(sign("PRJ-14/R1", "pm", 1));
  await query(sign("PRJ-14/R1", "business_owner", 2));
  await expect(query(sign("PRJ-14/R1", "pm", 3))).rejects.toThrow(/unique/i);
  await expect(query(revision("missing", 1))).rejects.toThrow(/foreign key/i);
  await expect(query(sign("missing", "pm", 1))).rejects.toThrow(/foreign key/i);
  expect(await query("SELECT revision FROM baseline_revision ORDER BY revision")).toEqual([{ revision: 1 }, { revision: 2 }]);
  expect(await query("SELECT role FROM baseline_signature ORDER BY role")).toEqual([{ role: "business_owner" }, { role: "pm" }]);
}

describe("baseline evidence migration", () => {
  test("sqlite preserves existing evidence and enforces history keys", async () => {
    const { before, migration } = split(readMigrations());
    const path = freshDbPath();
    const old = new Database(path, { create: true });
    let rows;
    try {
      applyMigrations(old, before);
      for (const sql of Object.values(seed)) old.exec(sql);
      rows = await existingRows(async sql => old.query(sql).all());
    } finally {
      old.close();
    }
    const db = openDb(path);
    try {
      const query: Query = async sql => db.query(sql).all();
      expect(await existingRows(query)).toEqual(rows);
      await verify(query, "sqlite", migration?.when);
    } finally {
      db.close();
    }
  });

  test("postgres preserves existing evidence and enforces history keys", async () => {
    const { before, migration } = split(readPgMigrations());
    const db = await freshPgDatabase({ empty: true });
    try {
      const query: Query = async sql => await db.sql.unsafe(sql);
      await runMigrations(db.sql, before);
      for (const sql of Object.values(seed)) await query(sql);
      const rows = await existingRows(query);
      await runMigrations(db.sql);
      expect(await existingRows(query)).toEqual(rows);
      await verify(query, "postgres", migration?.when);
    } finally {
      await db.drop();
    }
  }, spawnBudget(3));
});
