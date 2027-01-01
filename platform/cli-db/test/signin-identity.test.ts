import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession, findSigninSession } from "../../../apps/cli/src/jasper-signin.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const now = "2026-12-30T10:00:00.000Z";
const person = { google_sub: "legacy", email: "person@example.test", hd: "example.test", name: "Sam" };
const identity = { issuer: "https://accounts.google.com", subject: "Ab", verified_email: person.email, verified_at: now };

async function upgrade<M extends { tag: string }>(chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: (sql: string) => Promise<unknown[]>) {
  const index = chain.findIndex(m => m.tag === "0057_signin_identity");
  expect(chain[index - 1]?.tag).toBe("0056_pending_dependency_release");
  const legacy = chain.slice(0, index);
  await migrate(legacy);
  await query(`INSERT INTO signin_person (id, google_sub, email, name, hd, created_at, last_signin_at)
    VALUES (42, 'legacy', 'person@example.test', 'Sam', 'example.test', '${now}', '${now}')`);
  await query(`INSERT INTO signin_session (token_sha256, person_id, created_at, expires_at)
    VALUES ('digest', 42, '${now}', '2026-12-31T10:00:00.000Z')`);
  await query(`INSERT INTO initiative (key, seq, title, business, created_at) VALUES ('demo', 1, 'Demo', 'Demo', '${now}')`);
  await query(`INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at)
    VALUES ('release', 'demo', 1, 1, 'active', '${now}', '${now}')`);
  await query(`INSERT INTO package_snapshot (id, release_id, n, doc_item_id, doc_version, frozen_by, person_id, frozen_at)
    VALUES ('snapshot', 'release', 1, 'doc', 1, 'Sam', 42, '${now}')`);
  await query(`INSERT INTO snapshot_signature (snapshot_id, decision, person_id, signed_at, key_id, record_version, hmac)
    VALUES ('snapshot', 'plan_signed', 42, '${now}', 'key', '1', 'synthetic')`);
  const read = async () => [
    await query("SELECT * FROM signin_person"), await query("SELECT * FROM signin_session"),
    await query("SELECT * FROM snapshot_signature"),
  ];
  const before = await read();
  // The previous application can still open the database with its shorter journal.
  for (const steps of [chain, chain, legacy]) {
    await migrate(steps);
    expect(await read()).toEqual(before);
    expect(await query("SELECT * FROM signin_identity")).toEqual([]);
  }
}

for (const kind of ["sqlite", "postgres"] as const) describe(kind, () => {
  test("upgrade preserves people, sessions and signatures without enrolling anyone", async () => {
    if (kind === "sqlite") {
      const db = new Database(freshDbPath(), { create: true });
      try {
        db.exec("PRAGMA foreign_keys = ON");
        await upgrade(readMigrations(), steps => applyMigrations(db, steps), async statement => db.query(statement).all());
      } finally { db.close(); }
    } else {
      const pg = await freshPgDatabase({ empty: true });
      try {
        await upgrade(pgChain(), steps => runMigrations(pg.sql, steps), async statement => await pg.sql.unsafe(statement));
      } finally { await pg.drop(); }
    }
  }, spawnBudget(3));

  test("only one person can claim a subject, even after revocation and reopen", async () => {
    const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
    const opts = pg ? { kind, connection: { ...pg.options } } : { kind, path: freshDbPath() };
    const stores: Store[] = [];
    async function open() {
      const store = await openStore(opts);
      stores.push(store);
      return store;
    }
    async function close() {
      for (const store of stores.splice(0)) await store.close();
    }
    try {
      const a = await open();
      const b = await open();
      const id = await createSigninSession(a, person, "first", 0);
      const other = await createSigninSession(b, { ...person, google_sub: "second" }, "second", 0);
      const t = a.t.signinIdentity;
      const row = { ...identity, person_id: id };
      expect(await a.q.select().from(t)).toEqual([]);
      for (const invalid of [{ issuer: "" }, { issuer: "accounts.google.com" }, { subject: "" },
        { subject: "jasper-smoke" }, { person_id: -1 }, { verified_email: "" }]) {
        await expect(a.q.insert(t).values({ ...row, ...invalid }).execute()).rejects.toThrow();
      }

      if (a.sqlite) {
        for (const column of ["issuer", "subject", "verified_email", "verified_at", "revoked_at"]) {
          expect(() => a.sqlite!.run(`INSERT INTO signin_identity VALUES (?, ?, ?, ?, ?, ?)`,
            ["issuer", "subject", "person_id", "verified_email", "verified_at", "revoked_at"].map(key =>
              key === column ? "A\0B" : key === "person_id" ? id : "valid"))).toThrow(/signin_identity_text/);
        }
      }

      b.sqlite?.exec("PRAGMA busy_timeout = 0");
      const claim = () => b.q.insert(b.t.signinIdentity).values({ ...row, person_id: other }).execute();
      const { loser } = await a.txn("claim subject", async tx => {
        await tx.q.insert(t).values(row);
        if (b.sqlite) {
          expect(() => b.sqlite!.exec(`INSERT INTO signin_identity VALUES
            ('${row.issuer}', 'Ab', ${other}, '${person.email}', '${now}', NULL)`)).toThrow(/locked|busy/i);
          return { loser: null };
        }
        // PostgreSQL can reject the waiter before the winning transaction's caller resumes.
        const loser = claim().then(() => null, (error: unknown) => error);
        const deadline = performance.now() + 3000;
        while (performance.now() < deadline) {
          const [lock] = await tx.q.select({
            waiting: sql<boolean>`exists(select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid)))`,
          }).from(t);
          if (lock?.waiting) return { loser };
          await Bun.sleep(5);
        }
        throw new Error("Second claim did not wait for the first");
      });
      if (loser) {
        expect(await loser).toMatchObject({
          cause: { errno: "23505", constraint: "signin_identity_issuer_subject_pk" },
        });
      } else {
        await expect(claim()).rejects.toThrow();
      }
      expect(await a.q.select().from(t)).toEqual([{ ...row, revoked_at: null }]);
      await a.q.insert(t).values([{ ...row, subject: "ab" }, { ...row, issuer: "https://other.test", person_id: other }]);
      await expect(a.q.delete(a.t.signinPerson).where(eq(a.t.signinPerson.id, id)).execute()).rejects.toThrow();
      for (const revoked_at of [null, now]) {
        await a.q.update(t).set({ revoked_at });
        for (const change of [{ issuer: "new" }, { subject: "new" }, { person_id: other }]) {
          await expect(a.q.update(t).set(change).where(eq(t.subject, "ab")).execute()).rejects.toThrow();
        }
        await expect(a.q.delete(t).execute()).rejects.toThrow();
        await expect(claim()).rejects.toThrow();
        if (a.sqlite) {
          a.sqlite.exec("PRAGMA recursive_triggers = OFF");
          expect(() => a.sqlite!.exec(`INSERT OR REPLACE INTO signin_identity VALUES
            ('${row.issuer}', 'Ab', ${other}, '${person.email}', '${now}', NULL)`)).toThrow(/reserved/);
          expect(() => a.sqlite!.exec("UPDATE OR REPLACE signin_identity SET subject = 'Ab' WHERE subject = 'ab'")).toThrow();
        }
      }
      await expect(a.txn("rollback claim", async tx => {
        await tx.q.insert(t).values({ ...row, subject: "temporary" });
        await tx.q.insert(t).values(row);
      })).rejects.toThrow();
      await close();
      const reopened = await open();
      const rows = await reopened.q.select().from(reopened.t.signinIdentity);
      expect(rows).toHaveLength(3);
      expect(rows).toContainEqual({ ...row, revoked_at: now });
      expect(rows).toContainEqual({ ...row, subject: "ab", revoked_at: now });
      expect(rows).toContainEqual({ ...row, issuer: "https://other.test", person_id: other, revoked_at: now });
      expect(await createSigninSession(reopened, person, "third", 1)).toBe(id);
      expect((await findSigninSession(reopened, "first", person.hd, 2))?.personId).toBe(id);
    } finally {
      await close();
      await pg?.drop();
    }
  }, spawnBudget(3));
});
