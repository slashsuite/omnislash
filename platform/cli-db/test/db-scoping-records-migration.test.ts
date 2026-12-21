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
    VALUES ('PRJ-14/R1', 'PRJ-14', 1, 3, 'active', '2026-12-01', '2026-12-03')`,
  pack_revision: "INSERT INTO pack_revision VALUES ('pack1', 'PRJ-14/R1', 'C-3', 3, '{}', 'person:1', '2026-12-05')",
  staff_record: "INSERT INTO staff_record VALUES ('PRJ-14/R1', 'SR-4', 2, '{}')",
};

async function existingRows(query: Query) {
  return Promise.all(Object.keys(seed).map(table => query(`SELECT * FROM ${table}`)));
}

function split<M extends { tag: string }>(chain: M[]) {
  const index = chain.findIndex(m => m.tag.endsWith("_scoping_records"));
  return { before: index < 0 ? chain : chain.slice(0, index), migration: chain[index] };
}

async function verify(query: Query, dialect: "sqlite" | "postgres", when: number | undefined) {
  const columns = {
    scoping_record: ["release_id", "kind", "key", "revision", "record", "recorded_by", "recorded_at"],
    evidence_confirmation: ["release_id", "evidence", "seq", "against", "confirmed_by", "confirmed_at"],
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

  const record = (release: string, revision: number, kind = "fallback", key = "plan") =>
    `INSERT INTO scoping_record VALUES ('${release}', '${kind}', '${key}', ${revision}, '{}', 'person:1', '2026-12-19')`;
  const confirm = (release: string, seq: number) =>
    `INSERT INTO evidence_confirmation VALUES ('${release}', 'pack:C-3', ${seq}, '{"answer:A":3}', 'person:2', '2026-12-20')`;
  const release = "PRJ-14/R1";
  await query(record(release, 1));
  await query(record(release, 2));
  await query(record(release, 1, "condition", "SR-2"));
  await query(record(release, 1, "condition", "SR-3"));
  await query(record(release, 1, "cost"));
  await query(confirm(release, 1));
  await query(confirm(release, 2));
  await expect(query(record(release, 1))).rejects.toThrow(/unique/i);
  await expect(query(confirm(release, 1))).rejects.toThrow(/unique/i);
  await expect(query(record("missing", 1))).rejects.toThrow(/foreign key/i);
  await expect(query(confirm("missing", 1))).rejects.toThrow(/foreign key/i);
  expect(await query("SELECT revision FROM scoping_record WHERE kind = 'fallback' ORDER BY revision"))
    .toEqual([{ revision: 1 }, { revision: 2 }]);
  expect(await query("SELECT seq FROM evidence_confirmation ORDER BY seq")).toEqual([{ seq: 1 }, { seq: 2 }]);
}

describe("Scoping records migration", () => {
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
