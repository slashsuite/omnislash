











import type { SQL } from "bun";
import { freshPgDatabase, trackPgRelease } from "./harness.ts";
import { applyPgChain, leaseRealPgDb } from "./real-schema.ts";
import { openStore, type Store } from "../../src/db/store.ts";

export interface PgStoreLease {
  store: Store;
  /** The raw Bun SQL connection, for a test that asserts on rows directly rather than through a module. */
  sql: SQL;
  /** Close the store and hand the database back, emptied. Safe to call twice. */
  release(): Promise<void>;
}

/**
 * A Store backed by a pooled Postgres database with the real chain in it, empty.
 *
 * `openStore` rather than `getStore`: the per-process singleton is what cli.ts uses, and a module test
 * that took it would leak its connection into the next test file.
 *
 * `{ changesSchema: true }` is for a test that adds a function, trigger, column or table: a pooled database
 * cannot be reset past that (its release fails, naming this), so such a test gets a database of its own,
 * built and dropped the slow way.
 */
export async function freshPgStore(opts: { changesSchema?: boolean } = {}): Promise<PgStoreLease> {
  const lease = opts.changesSchema ? await ownRealPgDatabase() : await leaseRealPgDb();
  const store = await openStore({
    kind: "postgres",





    connection: { ...(lease.options as unknown as Record<string, unknown>), max: 2 },
  });
  let released = false;
  let untrack = () => {};
  const release = async () => {
    if (released) return;
    released = true;
    untrack();






    try {
      await lease.release();
    } finally {
      await store.close().catch(() => {});
    }
  };




  untrack = trackPgRelease(release);
  return { store, sql: lease.sql, release };
}

/** A database of the test's own with the real chain in it, released by dropping it. */
async function ownRealPgDatabase(): Promise<{ sql: SQL; options: unknown; release(): Promise<void> }> {
  const db = await freshPgDatabase({ empty: true });
  try {
    await applyPgChain(db.sql);
  } catch (err) {
    await db.drop();
    throw err;
  }
  return { sql: db.sql, options: db.options, release: () => db.drop() };
}
