import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession, digest, findSigninSession } from "../../../apps/cli/src/jasper-signin.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const now = "2026-12-30T10:00:00.000Z";
const person = { google_sub: "legacy", email: "person@example.test", hd: "example.test", name: "Sam" };
const identity = { issuer: "https://accounts.google.com", subject: "Ab", verified_email: person.email, verified_at: now };

async function upgrade<M extends { tag: string }>(chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: (sql: string) => Promise<unknown[]>) {
  const index = chain.findIndex(m => m.tag === "0058_organization_membership");
  expect(chain[index - 1]?.tag).toBe("0057_signin_identity");
  const legacy = chain.slice(0, index);
  await migrate(legacy);
  await query(`INSERT INTO signin_person (id, google_sub, email, name, hd, created_at, last_signin_at)
    VALUES (42, 'legacy', 'person@example.test', 'Sam', 'example.test', '${now}', '${now}')`);
  await query(`INSERT INTO signin_identity VALUES ('${identity.issuer}', 'legacy', 42, 'person@example.test', '${now}', NULL)`);
  await query(`INSERT INTO signin_session (token_sha256, person_id, created_at, expires_at)
    VALUES ('${digest("existing")}', 42, '${now}', '2026-12-31T10:00:00.000Z')`);
  await query(`INSERT INTO initiative (key, seq, title, business, created_at) VALUES ('demo', 1, 'Demo', 'Demo', '${now}')`);
  await query(`INSERT INTO initiative_release (id, initiative_key, seq, stage, state, opened_at, stage_entered_at)
    VALUES ('release', 'demo', 1, 1, 'active', '${now}', '${now}')`);
  await query(`INSERT INTO package_snapshot (id, release_id, n, doc_item_id, doc_version, frozen_by, person_id, frozen_at)
    VALUES ('snapshot', 'release', 1, 'doc', 1, 'Sam', 42, '${now}')`);
  await query(`INSERT INTO snapshot_signature (snapshot_id, decision, person_id, signed_at, key_id, record_version, hmac)
    VALUES ('snapshot', 'plan_signed', 42, '${now}', 'key', '1', 'synthetic')`);
  const read = async () => [
    await query("SELECT * FROM signin_person"), await query("SELECT * FROM signin_session"),
    await query("SELECT * FROM snapshot_signature"), await query("SELECT * FROM signin_identity"),
  ];
  const before = await read();
  for (const steps of [chain, chain, legacy]) {
    await migrate(steps);
    expect(await read()).toEqual(before);
    for (const table of ["organization", "work_identity", "organization_membership"]) {
      expect(await query(`SELECT * FROM ${table}`)).toEqual([]);
    }
  }
}

for (const kind of ["sqlite", "postgres"] as const) describe(kind, () => {
  test("upgrade preserves people, sessions and signatures without enrolling anyone", async () => {
    if (kind === "sqlite") {
      const db = new Database(freshDbPath(), { create: true });
      try {
        db.exec("PRAGMA foreign_keys = ON");
        await upgrade(readMigrations(), steps => applyMigrations(db, steps), async statement => db.query(statement).all());
        expect((await findSigninSession(db, "existing", person.hd, Date.parse(now)))?.personId).toBe(42);
      } finally { db.close(); }
    } else {
      const pg = await freshPgDatabase({ empty: true });
      try {
        await upgrade(pgChain(), steps => runMigrations(pg.sql, steps), async statement => await pg.sql.unsafe(statement));
        const reader = await openStore({ kind, connection: { ...pg.options }, migrate: false });
        try {
          expect((await findSigninSession(reader, "existing", person.hd, Date.parse(now)))?.personId).toBe(42);
        } finally { await reader.close(); }
      } finally { await pg.drop(); }
    }
  }, spawnBudget(3));

  test("work verification and membership history stay with the person across address reuse", async () => {
    const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
    const isolated = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
    const opts = pg ? { kind, connection: { ...pg.options } } : { kind, path: freshDbPath() };
    let store: Store = await openStore(opts);
    try {
      const { q, t } = store;
      const { organization: org, workIdentity: work, organizationMembership: members, signinIdentity: reservations } = t;
      const person_id = await createSigninSession(store, person, "first", 0);
      const other = await createSigninSession(store, { ...person, google_sub: "second" }, "second", 0);
      const smoke = await createSigninSession(store, { ...person, google_sub: "jasper-smoke" }, "smoke", 0);
      const { issuer } = identity;
      const binding = { person_id, issuer, subject: "legacy", work_verified_at: now };
      const episode = { id: "first", organization_key: "one", person_id, issuer, subject: "legacy", created_at: now };
      await q.insert(org).values(["one", "two", "three"].map(key => ({ key, display_name: "Team" })));
      await expect(q.insert(work).values(binding).execute()).rejects.toThrow();
      await q.insert(reservations).values([
        { ...identity, person_id, subject: "legacy" },
        { ...identity, person_id },
        { ...identity, person_id, subject: "second" },
        { ...identity, person_id, subject: "old", revoked_at: now },
        { ...identity, person_id: smoke, subject: "test" },
        { ...identity, person_id, issuer: "https://other.test" },
      ]);
      await expect(q.insert(members).values(episode).execute()).rejects.toThrow();
      for (const invalid of [{ person_id: other, subject: "Ab" }, { subject: "second" }, { subject: "old" },
        { person_id: smoke, subject: "test" }, { issuer: "https://other.test", subject: "Ab" }, { work_verified_at: "" }]) {
        await expect(q.insert(work).values({ ...binding, ...invalid }).execute()).rejects.toThrow();
      }
      await q.insert(work).values([binding, { ...binding, subject: "Ab" }]);
      await expect(q.delete(work).execute()).rejects.toThrow();
      await expect(q.insert(members).values({ ...episode, person_id: other }).execute()).rejects.toThrow();
      await q.insert(members).values([episode, { ...episode, id: "shared", organization_key: "two" }]);
      const rejoin = { ...episode, id: "next", subject: "Ab" };
      await expect(q.insert(members).values(rejoin).execute()).rejects.toThrow();
      if (store.sqlite) {
        const db = store.sqlite;
        db.exec("PRAGMA recursive_triggers = OFF");
        for (const statement of [
          "INSERT OR REPLACE INTO organization VALUES ('one', 'Other')",
          "INSERT OR REPLACE INTO work_identity SELECT * FROM work_identity",
          "INSERT OR REPLACE INTO organization_membership SELECT * FROM organization_membership",
          `INSERT OR REPLACE INTO organization_membership VALUES ('new', 'one', ${person_id}, '${issuer}', 'Ab', '${now}', NULL)`,
          "UPDATE OR REPLACE organization_membership SET id = 'first' WHERE id = 'shared'",
        ]) expect(() => db.exec(statement)).toThrow();
      }
      await q.update(members).set({ removed_at: now }).where(eq(members.id, "first"));
      await q.insert(members).values(rejoin);
      await q.update(org).set({ display_name: "Renamed" }).where(eq(org.key, "one"));
      await expect(q.update(org).set({ key: "new" }).where(eq(org.key, "three")).execute()).rejects.toThrow();
      for (const change of [{ id: "other" }, { person_id: other }, { organization_key: "two" }, { subject: "Ab" },
        { issuer: "other" }, { created_at: "later" }, { removed_at: "later" }]) {
        await expect(q.update(members).set(change).where(eq(members.id, "first")).execute()).rejects.toThrow();
      }
      await q.update(work).set({ disabled_at: now }).where(eq(work.subject, "Ab"));
      for (const change of [{ person_id: other }, { subject: "old" }, { work_verified_at: "later" },
        { disabled_at: null }, { disabled_at: "later" }]) {
        await expect(q.update(work).set(change).where(eq(work.subject, "Ab")).execute()).rejects.toThrow();
      }
      await q.update(reservations).set({ revoked_at: now }).where(eq(reservations.subject, "legacy"));
      for (const subject of ["Ab", "legacy"]) {
        await expect(q.insert(members).values({ ...episode, id: "third", organization_key: "three", subject }).execute()).rejects.toThrow();
      }
      await q.update(members).set({ removed_at: now }).where(eq(members.id, "next"));
      await expect(q.update(members).set({ removed_at: null }).where(eq(members.id, "first")).execute()).rejects.toThrow();
      await expect(q.delete(org).where(eq(org.key, "three")).execute()).rejects.toThrow();
      await expect(q.delete(members).execute()).rejects.toThrow();
      await expect(store.txn("rollback enrollment", async tx => {
        await tx.q.insert(org).values({ key: "rollback", display_name: "Test" });
        await tx.q.insert(members).values(episode);
      })).rejects.toThrow();
      await store.close();
      store = await openStore(opts);
      expect(await store.q.select().from(org)).toHaveLength(3);
      expect(await store.q.select().from(members).orderBy(members.id)).toEqual([
        { ...episode, removed_at: now }, { ...rejoin, removed_at: now },
        { ...episode, id: "shared", organization_key: "two", removed_at: null },
      ]);
      expect((await findSigninSession(store, "second", person.hd, 1))?.personId).toBe(other);
      expect(await store.q.select().from(members).where(eq(members.person_id, other))).toEqual([]);
      const separate = await openStore(isolated ? { kind, connection: { ...isolated.options } } : { kind, path: freshDbPath() });
      try {
        expect(await separate.q.select().from(members)).toEqual([]);
        expect(await separate.q.select().from(work)).toEqual([]);
        expect(await separate.q.select().from(org)).toEqual([]);
      } finally { await separate.close(); }
    } finally {
      await store.close();
      await pg?.drop();
      await isolated?.drop();
    }
  }, spawnBudget(3));
});
