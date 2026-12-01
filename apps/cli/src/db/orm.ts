import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { Database } from "bun:sqlite";
import * as schema from "./schema.ts";

// Re-export the drizzle query operators through this bridge so consumers that live OUTSIDE apps/cli
// (the pillar domain modules — decision #26) can build queries without taking their own drizzle-orm
// dependency: drizzle-orm is a dep of apps/cli only, and resolving it from THIS file's location works.
export { eq, desc, and, or, gte, lte, inArray, sql } from "drizzle-orm";
// unionAll lives in the sqlite-core subpath (not the drizzle-orm root); the split-aware
// category_contributions read model (domains/personal) composes its two legs with it.
export { unionAll } from "drizzle-orm/sqlite-core";

// Drizzle query layer over the existing bun:sqlite handle (095). One drizzle instance per DB handle
// (memoised). The DDL/migration harness stays raw for now (proven + FTS5-aware); this replaces the
// query sites. FTS MATCH search remains raw SQL — Drizzle doesn't model fts5 virtual tables.
const cache = new WeakMap<Database, BunSQLiteDatabase<typeof schema>>();

export function orm(db: Database): BunSQLiteDatabase<typeof schema> {
  let d = cache.get(db);
  if (!d) {
    d = drizzle(db, { schema });
    cache.set(db, d);
  }
  return d;
}
