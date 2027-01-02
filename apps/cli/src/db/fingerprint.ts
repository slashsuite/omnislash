import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";







/** Domain tables only: drizzle's bookkeeping table is migration-runner state, not part of the shape. */
export function tableNames(db: Database): string[] {
  return (
    db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
}

export function schemaFingerprint(db: Database): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const t of tableNames(db)) {
    out[t] = (
      db.query(`PRAGMA table_info("${t}")`).all() as {
        name: string;
        type: string;
        notnull: number;
        pk: number;
        dflt_value: unknown;
      }[]
    ).map((c) => ({
      name: c.name,
      type: c.type,
      notnull: c.notnull,
      pk: c.pk,
      dflt: c.dflt_value,
    }));
  }
  return out;
}

/** A short, comparable digest of the fingerprint, for storing beside a replica and comparing on read. */
export function schemaFingerprintHash(db: Database): string {
  return createHash("sha256").update(JSON.stringify(schemaFingerprint(db))).digest("hex").slice(0, 16);
}
