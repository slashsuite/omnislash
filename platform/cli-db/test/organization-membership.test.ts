import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { rmSync } from "node:fs";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession, digest, findSigninSession } from "../../../apps/cli/src/jasper-signin.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const now = "2026-12-30T10:00:00.000Z";
const person = { google_sub: "legacy", email: "person@example.test", hd: "example.test", name: "Sam" };
const identity = { issuer: "https://accounts.google.com", subject: "Ab", verified_email: person.email, verified_at: now };

const personalPerson = {
  id: 43,
  google_sub: "personal-fixture",
  email: "personal@example.test",
  name: "Casey",
  hd: "",
  created_at: now,
  last_signin_at: now,
};
const personalReservation = {
  issuer: identity.issuer,
  subject: personalPerson.google_sub,
  person_id: personalPerson.id,
  verified_email: personalPerson.email,
  verified_at: now,
  revoked_at: null,
};
const testProject = {
  key: "unmapped-project",
  seq: 1,
  workspace: "test",
  smoke_run_id: null,
  title: "Unmapped project",
  business: "Fixture",
  created_at: now,
} as const;
const initialRelease = {
  id: "unmapped-opening",
  initiative_key: testProject.key,
  seq: 1,
  stage: 1,
  state: "active",
  close_reason: null,
  opened_at: now,
  stage_entered_at: now,
  closed_at: null,
} as const;

async function insertPersonalStorage({ q, t }: Store) {
  await q.insert(t.signinPerson).values(personalPerson);
  await q.insert(t.signinIdentity).values(personalReservation);
  await q.insert(t.initiative).values(testProject);
  await q.insert(t.initiativeRelease).values(initialRelease);
}

async function expectPersonalStorage({ q, t }: Store) {
  expect(await q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personalPerson.id))).toEqual([personalPerson]);
  expect(await q.select().from(t.signinIdentity).where(eq(t.signinIdentity.person_id, personalPerson.id))).toEqual([personalReservation]);
  expect(await q.select().from(t.initiative).where(eq(t.initiative.key, testProject.key))).toEqual([testProject]);
  expect(await q.select().from(t.initiativeRelease).where(eq(t.initiativeRelease.initiative_key, testProject.key))).toEqual([initialRelease]);
  expect(await q.select().from(t.workIdentity)).toEqual([]);
  expect(await q.select().from(t.organization)).toEqual([]);
  expect(await q.select().from(t.organizationMembership)).toEqual([]);
}

function removeSqliteFixture(path: string) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}

async function upgrade<M extends { tag: string }>(chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: (sql: string) => Promise<unknown[]>, seedPersonal: () => Promise<void>) {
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
  await seedPersonal();
  const read = async () => [
    await query("SELECT * FROM signin_person ORDER BY id"), await query("SELECT * FROM signin_session"),
    await query("SELECT * FROM snapshot_signature"), await query("SELECT * FROM signin_identity ORDER BY person_id"),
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
  test("fresh store persists a personal identity and separate Test project without enrollment", async () => {
    const path = freshDbPath();
    const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
    const opts = pg ? { kind, connection: { ...pg.options } } : { kind, path };
    try {
      const writer = await openStore({ ...opts, create: true });
      try {
        await insertPersonalStorage(writer);
        await expectPersonalStorage(writer);
      } finally { await writer.close(); }
      const reader = await openStore({ ...opts, migrate: false });
      try {
        await expectPersonalStorage(reader);
      } finally { await reader.close(); }
    } finally {
      if (pg) await pg.drop();
      else removeSqliteFixture(path);
    }
  }, spawnBudget(3));

  test("upgrade preserves people, sessions and signatures without enrolling anyone", async () => {
    const path = freshDbPath();
    const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
    const opts = pg ? { kind, connection: { ...pg.options } } : { kind, path };
    try {
      if (pg) {
        await upgrade(pgChain(), steps => runMigrations(pg.sql, steps), async statement => await pg.sql.unsafe(statement), async () => {
          const writer = await openStore({ ...opts, migrate: false });
          try {
            await insertPersonalStorage(writer);
          } finally { await writer.close(); }
        });
      } else {
        const db = new Database(path, { create: true });
        try {
          db.exec("PRAGMA foreign_keys = ON");
          await upgrade(readMigrations(), steps => applyMigrations(db, steps), async statement => db.query(statement).all(),
            () => insertPersonalStorage(sqliteStoreFor(db)));
        } finally { db.close(); }
      }
      const reader = await openStore({ ...opts, migrate: false });
      try {
        await expectPersonalStorage(reader);
        expect((await findSigninSession(reader, "existing", person.hd, Date.parse(now)))?.personId).toBe(42);
      } finally { await reader.close(); }
    } finally {
      if (pg) await pg.drop();
      else removeSqliteFixture(path);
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
