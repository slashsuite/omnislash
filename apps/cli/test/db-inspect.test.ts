import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyPgMigrations } from "../src/db/pg/migrate.ts";

// Only this CLI suite needs Postgres. Warm the cluster outside every test timeout
// before loading the harness, without starting it for unrelated CLI file runs.
await import("./pg/warm.ts");
const { freshPgDatabase } = await import("./pg/harness.ts");
type PgDatabase = Awaited<ReturnType<typeof freshPgDatabase>>;

function inspect(number: string, response: unknown, host = "test-host", db?: PgDatabase, database = db?.name ?? "test") {
  const dir = mkdtempSync(join(tmpdir(), "inspect-"));
  try {
    const config = join(dir, db ? ".config" : "xdg");
    mkdirSync(join(config, "ob"), { recursive: true });
    const urlFile = join(dir, "url");
    if (db) writeFileSync(urlFile, db.url.replace("ob@/", "ob:private-error@localhost:5432/"));
    writeFileSync(join(config, "ob/db-inspect.json"), JSON.stringify({ host, database, urlFile }));
    writeFileSync(join(dir, "ssh"), `#!/bin/sh
[ "$*" = "-oBatchMode=yes -oConnectTimeout=5 test-host bun -" ] || exit 1
if [ -n "$RUN_BUN" ]; then exec "$RUN_BUN" -; fi
echo private-error >&2
[ -n "$REPLY_JSON" ] || exit 1
printf '%s' "$REPLY_JSON"
`, { mode: 0o700 });
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/index.ts"), "db", "inspect", number, "--json"], {
      cwd: dir,
      env: {
        HOME: dir, PATH: dir,
        ...(db ? { RUN_BUN: process.execPath } : {
          XDG_CONFIG_HOME: config, OMNISLASH_API: "http://127.0.0.1:1", OMNISLASH_API_TOKEN: "private-error",
        }),
        REPLY_JSON: typeof response === "string" ? response : response ? JSON.stringify(response) : "",
      },
      stderr: "pipe",
    });
    return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("XDG profile runs locally with an unreachable API configured", () => {
  const objects = [{ name: "initiative_workspace_seq", kind: "i" }];
  const ok = inspect("0039", { applied: true, objects });
  expect(ok.code).toBe(0);
  expect(JSON.parse(ok.out).verified).toBe(true);
}, 30000);

test("db inspect rejects invalid migrations and SSH options", () => {
  expect(inspect("../", null).err).toContain("usage:");
  expect(inspect("9999", null).err).toContain("unknown Postgres migration");
  expect(inspect("0030", null, "-V").err).toContain("configure host");
}, 30000);

test("db inspect never echoes malformed output or remote diagnostics", () => {
  for (const reply of ["postgres://private-error", null, { applied: "private-error", objects: [] },
    { applied: true, objects: [null] }, { applied: true, objects: [], extra: "private-error" }]) {
    const result = inspect("0039", reply);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("inspection failed");
    expect(result.out + result.err).not.toContain("private-error");
  }
}, 30000);

test("HOME profile executes the fixed program against a migrated database in a read-only transaction", async () => {
  const db = await freshPgDatabase({ empty: true });
  try {
    await applyPgMigrations(db.sql);
    const check = (name = db.name) => inspect("0039", null, "test-host", db, name);
    const before = await db.sql`SELECT * FROM __drizzle_migrations ORDER BY id`;
    const ok = check();
    expect(ok.err).toBe("");
    expect(JSON.parse(ok.out).verified).toBe(true);
    const wrong = check("other");
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toContain("inspection failed");
    expect(wrong.out + wrong.err).not.toContain("private-error");
    // Independently observe the transaction mode at the journal read.
    await db.sql`ALTER TABLE __drizzle_migrations RENAME TO ledger`;
    await db.sql`CREATE VIEW __drizzle_migrations AS SELECT hash FROM ledger WHERE current_setting('transaction_read_only') = 'on'`;
    expect(check().code).toBe(0);
    expect(await db.sql`SELECT * FROM ledger ORDER BY id`).toEqual(before);
    const failedCheck = () => {
      const result = check();
      expect(result.code).not.toBe(0);
      return JSON.parse(result.out);
    };
    await db.sql`DROP INDEX initiative_workspace_seq`;
    expect(failedCheck().missing).toEqual(["initiative_workspace_seq"]);
    await db.sql`CREATE TABLE initiative_workspace_seq (id int)`;
    expect(failedCheck().missing).toEqual(["initiative_workspace_seq"]);
    await db.sql`DROP TABLE initiative_workspace_seq`;
    await db.sql`CREATE UNIQUE INDEX initiative_workspace_seq ON initiative (workspace, seq)`;
    await db.sql`UPDATE ledger SET hash = 'different'`;
    expect(failedCheck().applied).toBe(false);
  } finally {
    await db.drop();
  }
}, 30000);
