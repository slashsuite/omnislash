// OS-290: a command plugin under OMNISLASH_STORE=postgres (the default store). It is served like a ported
// command: its handler runs, its raw `db` refuses by name, and no SQLite file is ever created. The store
// singleton is primed with the harness's connection the same way pg-cli-coord-337 does (see there for why).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { getStore, resetStore, STORE_ENV } from "../../../apps/cli/src/db/store.ts";

const PG_BUDGET = spawnBudget(4);
const HELLO = join(import.meta.dir, "..", "..", "..", "apps", "cli", "test", "fixtures", "plugins", "hello.ts");
const prevFile = process.env.OB_PLUGINS_FILE;

afterEach(async () => {
  process.env[STORE_ENV] = "sqlite";
  if (prevFile === undefined) delete process.env.OB_PLUGINS_FILE;
  else process.env.OB_PLUGINS_FILE = prevFile;
  await resetStore();
});

describe("OS-290: a command plugin on the Postgres store", () => {
  test(
    "runs its handler, refuses its raw db by name, and never creates the SQLite file",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob290-pg-"));
      const list = join(dir, "plugins.json");
      writeFileSync(list, JSON.stringify({ plugins: [HELLO] }));
      process.env.OB_PLUGINS_FILE = list;
      const dbPath = join(dir, "must-never-exist.sqlite");
      process.env[STORE_ENV] = "postgres";
      const ob = async (...args: string[]) => {
        await getStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        return runCli(dbPath, args);
      };
      try {
        const ok = await ob("greet", "pg", "--greeting", "hi");
        expect(ok.err).toBe("");
        expect(ok.code).toBe(0);
        expect(ok.out).toContain("hi, pg (mode human)");
        const touch = await ob("greet", "--touch-db");
        expect(touch.code).toBe(1);
        expect(touch.err).toContain("greet");
        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await lease.release();
      }
    },
    PG_BUDGET,
  );
});
