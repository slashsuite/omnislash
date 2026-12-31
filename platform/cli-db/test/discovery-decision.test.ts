import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

type Query = (sql: string) => Promise<unknown[]>;
const now = "2026-12-30T10:00:00.000Z";
const no = {
  release_id: "first", version: 1, request_revision: 1, person_id: 42, recorded_at: now,
  scope: "routing", answer: "no", reason: "anonymous", information: null, purpose: null, selected_ids: null,
};
const yes = {
  ...no, version: 3, request_revision: 2, answer: "yes", reason: null,
  information: "contact details", purpose: "routing", selected_ids: '["POP-14", "POP-1"]',
};
const history = [
  no, { ...no, version: 2, answer: "unsure", reason: "Which categories?" }, yes,
  { ...no, version: 4, request_revision: 2, answer: "withdrawn", reason: "scope changed" },
  { ...no, release_id: "second" },
];
const readHistory = "SELECT * FROM discovery_decision ORDER BY release_id, version";

// Only synthetic literals. Use the same statements on both engines.
function insert(row: Record<string, unknown>) {
  const values = Object.values(row).map(value => value === null ? "NULL" : typeof value === "string"
    ? `'${value.replaceAll("'", "''")}'` : String(value));
  return `INSERT INTO discovery_decision (${Object.keys(row).join(", ")}) VALUES (${values.join(", ")})`;
}

async function seed(query: Query) {
  await query(`INSERT INTO signin_person (id, google_sub, email, name, hd, created_at, last_signin_at)
    VALUES (42,'demo','sam@example.test','Sam','example.test','${now}','${now}')`);
  await query(`INSERT INTO initiative (key, seq, title, business, created_at) VALUES ('demo',1,'Demo','Demo','${now}')`);
  await query(`INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at)
    VALUES ('first','demo',1,2,'active','${now}','${now}'), ('second','demo',2,1,'active','${now}','${now}')`);
  await query(`INSERT INTO release_intake (release_id, problem, who_today, volume, success, safe_example,
    requested_by, revision, updated_by, updated_at)
    SELECT id,'work','team','daily','done','demo','Sam',2,'Sam','${now}' FROM initiative_release`);
  await query(`INSERT INTO package_snapshot (id, release_id, n, doc_item_id, doc_version, frozen_by, person_id, frozen_at)
    VALUES ('snapshot','first',1,'doc',1,'Sam',42,'${now}')`);
  await query(`INSERT INTO snapshot_signature (snapshot_id, decision, person_id, signed_at, key_id, record_version, hmac)
    VALUES ('snapshot','plan_signed',42,'${now}','key','1','synthetic')`);
  await query(`INSERT INTO item (id, type, title, status, created_at, updated_at)
    VALUES ('doc','task','Evidence','done','${now}','${now}')`);
  for (let i = 1; i <= 14; i++) {
    const decision = i <= 9 ? `1,'["doc"]','cleared','Sam','io','${now}',3` : "NULL,'[]',NULL,NULL,NULL,NULL,1";
    await query(`INSERT INTO popia_item (initiative, release, pop_id, applicable, evidence, decision, decided_by,
      decided_role, decided_at, revision) VALUES ('demo','R1','POP-${i}',${decision})`);
    await query(`INSERT INTO popia_history VALUES ('demo','R1','POP-${i}','open','Sam','pm','${now}','{"revision":1}')`);
  }
}

async function exercise<M extends { tag: string }>(upgrade: boolean, chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: Query, race: (statement: string) => Promise<void>, sqlite: boolean) {
  const index = chain.findIndex(m => m.tag === "0059_discovery_decision");
  expect(chain[index - 1]?.tag).toBe("0058_organization_membership");
  await migrate(upgrade ? chain.slice(0, index) : chain);
  if (!upgrade) expect(await query(readHistory)).toEqual([]);
  await seed(query);
  const prior = async () => {
    const rows = [];
    for (const table of ["popia_item", "popia_history", "item", "snapshot_signature", "package_snapshot",
      "initiative_release", "release_intake", "signin_person"]) {
      rows.push(await query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`));
    }
    return rows;
  };
  const before = await prior();
  await migrate(chain);
  expect(await query(readHistory)).toEqual([]);
  expect(await prior()).toEqual(before);
  for (const row of history.toReversed()) await query(insert(row));
  await migrate(chain);
  expect(await query(readHistory)).toEqual(history);

  for (const patch of [
    { release_id: "missing" }, { person_id: 999 }, { version: 0 }, { version: -1 }, { request_revision: 0 },
    { request_revision: -1 }, { scope: " \t\n" }, { scope: "\u0085" }, { reason: "\u0085" }, { recorded_at: "" }, { answer: "maybe" },
    ...["no", "unsure", "withdrawn"].flatMap(answer => [
      { answer, reason: null }, { answer, reason: " " }, { answer, information: "names" },
      { answer, purpose: "routing" }, { answer, selected_ids: yes.selected_ids },
    ]),
  ]) {
    await expect(query(insert({ ...no, version: 5, ...patch }))).rejects.toThrow();
  }
  for (const patch of [
    { information: null }, { purpose: null }, { information: "\u00a0" }, { purpose: "\n" }, { reason: "extra" },
    ...[null, "", "[", "[]", "{}", "true", "[null]", "[1]", '["POP-1","POP-1"]',
      '["POP-0"]', '["POP-15"]', '["POP-01"]', '["POP-1\\u0000"]', '[["POP-1"]]'].map(selected_ids => ({ selected_ids })),
  ]) {
    await expect(query(insert({ ...yes, version: 5, ...patch }))).rejects.toThrow();
  }
  await expect(query(insert(no))).rejects.toThrow();
  await expect(query("UPDATE discovery_decision SET scope = 'other'")).rejects.toThrow(/permanent/);
  await expect(query("DELETE FROM discovery_decision")).rejects.toThrow(/permanent/);
  if (sqlite) {
    await query("PRAGMA recursive_triggers = OFF");
    await expect(query(insert({ ...no, reason: "other" }).replace("INSERT", "INSERT OR REPLACE"))).rejects.toThrow(/duplicate/);
    await expect(query(insert({ ...no, version: 5.5 }))).rejects.toThrow();
    await expect(query(insert({ ...no, version: 5, request_revision: 1.5 }))).rejects.toThrow();
  }
  expect(await query(readHistory)).toEqual(history);
  const next = { ...no, release_id: "second", version: 2 };
  await race(insert(next));
  expect(await query(readHistory)).toEqual([...history, next]);
  expect(await prior()).toEqual(before);
}

for (const upgrade of [false, true]) describe(upgrade ? "upgrade" : "fresh", () => {
  test("SQLite preserves discovery and item history", async () => {
    const path = freshDbPath();
    const db = new Database(path, { create: true });
    try {
      db.exec("PRAGMA foreign_keys = ON");
      await exercise(upgrade, readMigrations(), steps => applyMigrations(db, steps), async sql => db.query(sql).all(),
        async statement => {
          const attempt = async () => {
            const child = Bun.spawn([process.execPath, "-e", `
              import { Database } from "bun:sqlite";
              const db = new Database(process.argv[1]);
              db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
              db.run(process.argv[2]);`, path, statement], { stderr: "pipe" });
            return { code: await child.exited, error: await child.stderr.text() };
          };
          const outcomes = await Promise.all([attempt(), attempt()]);
          expect(outcomes.filter(r => r.code === 0)).toHaveLength(1);
          expect(outcomes.find(r => r.code !== 0)?.error).toContain("duplicate discovery version");
        }, true);
    } finally { db.close(); }
  }, spawnBudget(3));

  test("PostgreSQL preserves discovery and item history", async () => {
    const pg = await freshPgDatabase({ empty: true });
    const other = new SQL(pg.options);
    try {
      await exercise(upgrade, pgChain(), steps => runMigrations(pg.sql, steps), async sql => await pg.sql.unsafe(sql),
        async statement => {
          const results = await Promise.allSettled([pg.sql.unsafe(statement), other.unsafe(statement)]);
          expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
          expect(results.find(r => r.status === "rejected")?.reason.errno).toBe("23505");
        }, false);
    } finally { await other.end(); await pg.drop(); }
  }, spawnBudget(3));
});
