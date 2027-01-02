























import type { Database } from "bun:sqlite";
import { inArray, sql } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";

/**
 * The ids of every item matching an `ob search` query.
 *
 * Throws on a query fts5 rejects (a stray operator), which is the behaviour `ob search` already had and
 * reports as `invalid search query`. The Postgres branch cannot raise that: ob 322's translator treats
 * anything it does not recognise as a term, so an unparseable query returns no rows rather than an
 * error. That is a small, deliberate improvement rather than a divergence worth undoing.
 */
export async function searchItemIds(db: Database | Store, query: string, opts: { allowedProjects?: ReadonlySet<string> | undefined } = {}): Promise<string[]> {
  const ids = await searchAll(db, query);
  const allowed = opts.allowedProjects;
  if (!allowed) return ids;

  if (ids.length === 0 || allowed.size === 0) return [];
  const s = asStore(db);
  const rows = (await s.q
    .select({ id: s.t.item.id, project_id: s.t.item.project_id })
    .from(s.t.item)
    .where(inArray(s.t.item.id, ids))) as Array<{ id: string; project_id: string | null }>;
  const keep = new Set(rows.filter((r) => r.project_id !== null && allowed.has(r.project_id)).map((r) => r.id));
  return ids.filter((id) => keep.has(id));
}

async function searchAll(db: Database | Store, query: string): Promise<string[]> {
  const s = asStore(db);
  if (s.kind === "sqlite") {


    const rows = s.q.all(sql`SELECT item_id FROM item_fts WHERE item_fts MATCH ${query}`) as Array<{
      item_id: string;
    }>;
    return [...new Set(rows.map((r) => r.item_id))];
  }


  const { itemSearch, runSearch } = await import("./db/pg/search.ts");
  const { item } = await import("./db/pg/schema.ts");
  const q = s.q as unknown as {
    select: (cols: unknown) => {
      from: (t: unknown) => {
        where: (w: unknown) => { orderBy: (o: unknown) => Promise<Array<{ item_id: string }>> };
      };
    };
  };
  const rows = await runSearch(itemSearch(query), (where) =>
    q
      .select({ item_id: item.id })
      .from(item)


      .where(where)
      .orderBy(sql`CAST(${item.id} AS INTEGER)`),
  );
  return [...new Set(rows.map((r) => r.item_id))];
}
