import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { Database } from "bun:sqlite";
import * as schema from "./schema.ts";




export { eq, desc, and, or, gte, lte, inArray, sql } from "drizzle-orm";


export { unionAll } from "drizzle-orm/sqlite-core";




const cache = new WeakMap<Database, BunSQLiteDatabase<typeof schema>>();

export function orm(db: Database): BunSQLiteDatabase<typeof schema> {
  let d = cache.get(db);
  if (!d) {
    d = drizzle(db, { schema });
    cache.set(db, d);
  }
  return d;
}
