

















import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { searchItemIds } from "../../../apps/cli/src/search.ts";

const PG_BUDGET = spawnBudget(3);


const CORPUS: Array<{ title: string; body: string | null }> = [
  { title: "port the cli to Postgres", body: "the migration of apps/cli, 265 call sites" },
  { title: "migrating the dashboard", body: "phase five of the cutover" },
  { title: "mail alex@acmecorp.example.com about the window", body: null },
  { title: "the fingerprint lives in apps/cli/src/db/schema.ts", body: null },
  { title: "ob-322 replaced fts5 with tsvector", body: "generated columns, GIN indexes" },
  { title: "a café in Elmsworth", body: "flat white" },
];

async function seed(store: Store): Promise<string[]> {
  const ids: string[] = [];
  for (const row of CORPUS) ids.push(await createItem(store, { type: "task", title: row.title, body: row.body }));
  return ids;
}

describe("ob 337 pass 4: ob search runs on both engines, and Postgres loses nothing", () => {
  test(
    "every SQLite hit is also a Postgres hit, and Postgres finds more where 322 said it would",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob337s-"));
      const previousCreate = process.env.OMNISLASH_DB_CREATE;
      process.env.OMNISLASH_DB_CREATE = "1";
      let pg: Store | undefined;
      let sqlite: Store | undefined;
      try {
        pg = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        sqlite = await openStore({ kind: "sqlite", path: join(dir, "omnislash.sqlite"), create: true });

        const pgIds = await seed(pg);
        const sqliteIds = await seed(sqlite);

        expect(pgIds).toEqual(sqliteIds);
        const [cli, dashboard, email, path, ticket, cafe] = sqliteIds as [string, string, string, string, string, string];

        const on = async (store: Store, query: string): Promise<string[]> =>
          (await searchItemIds(store, query)).sort();


        expect(await on(sqlite, "postgres")).toEqual([cli]);
        expect(await on(pg, "postgres")).toEqual([cli]);
        expect(await on(sqlite, "cutover")).toEqual([dashboard]);
        expect(await on(pg, "cutover")).toEqual([dashboard]);

        expect(await on(sqlite, "postgres OR cutover")).toEqual([cli, dashboard].sort());
        expect(await on(pg, "postgres OR cutover")).toEqual([cli, dashboard].sort());


        const queries = ["postgres", "cutover", "migration", "fts5", "dashboard", "window", "indexes"];
        for (const query of queries) {
          const fromSqlite = await on(sqlite, query);
          const fromPg = await on(pg, query);
          expect({ query, missing: fromSqlite.filter((id) => !fromPg.includes(id)) }).toEqual({ query, missing: [] });
        }



        expect(await on(sqlite, "migration")).toEqual([cli]);
        expect(await on(pg, "migration")).toEqual([cli, dashboard].sort());





        expect(await on(sqlite, "acmecorp")).toEqual([email]);
        expect(await on(pg, "acmecorp")).toEqual([email]);
        expect(await on(sqlite, "schema")).toEqual([path]);
        expect(await on(pg, "schema")).toEqual([path]);




        expect(await on(pg, "322")).toEqual([ticket]);




        expect(await on(pg, "cafe")).toEqual([cafe]);




        expect(await on(pg, 'unbalanced "')).toEqual([]);
      } finally {
        await pg?.close();
        await sqlite?.close();
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
        if (previousCreate === undefined) delete process.env.OMNISLASH_DB_CREATE;
        else process.env.OMNISLASH_DB_CREATE = previousCreate;
      }
    },
    PG_BUDGET,
  );
});
