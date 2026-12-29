import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  architectActivity, automationRestriction, recordArchitectWork, reportArchitectIdle, updateArchitectPolicy,
} from "../../../apps/cli/src/architect-activity.ts";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const start = "2026-12-29T10:00:00.000Z";
const end = "2026-12-29T11:00:00.000Z";
const ticket = { projectId: "first", itemId: "42" };
const whole = { projectId: "second" };
const hold = { start, end, exceptions: [ticket, whole] };
const empty = { revision: 0, idleRevision: null, idle: false };

async function upgrade<M extends { tag: string }>(chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: (sql: string) => Promise<unknown[]>) {
  const index = chain.findIndex(m => m.tag === "0053_architect_activity");
  expect(chain[index - 1]?.tag).toBe("0052_project_solo");
  await migrate(chain.slice(0, index));
  await query(`INSERT INTO project_group (name, created_at) VALUES ('alpha', '${start}')`);
  await query(`INSERT INTO role_run (team, role, t3_host, started_at, last_activity_at, successor_note)
    VALUES ('alpha', 'architect', 'local', '${start}', '${start}', 'keep')`);
  const before = await query("SELECT * FROM role_run");
  await migrate(chain);
  await migrate(chain);
  expect(await query("SELECT * FROM role_run")).toEqual(before);
  expect(await query("SELECT * FROM architect_activity")).toEqual([]);
}

for (const kind of ["sqlite", "postgres"] as const) describe(kind, () => {
  test("upgrade preserves existing role data and can be repeated", async () => {
    if (kind === "sqlite") {
      const db = new Database(freshDbPath(), { create: true });
      try {
        db.exec("PRAGMA foreign_keys = ON");
        await upgrade(readMigrations(), steps => applyMigrations(db, steps), async sql => db.query(sql).all());
      } finally { db.close(); }
    } else {
      const db = await freshPgDatabase({ empty: true });
      try {
        await upgrade(pgChain(), steps => runMigrations(db.sql, steps), async sql => await db.sql.unsafe(sql));
      } finally { await db.drop(); }
    }
  }, spawnBudget(3));

  async function fixture(body: (a: Store, b: Store, reopen: () => Promise<Store>) => Promise<void>) {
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
      await a.q.insert(a.t.team).values(["alpha", "beta"].map(name => ({ name, created_at: start })));
      await body(a, await open(), async () => { await close(); return open(); });
    } finally {
      await close();
      await pg?.drop();
    }
  }

  test("idle before work is invalidated, idle after unseen work conflicts, and retries survive restart",
    () => fixture(async (reader, writer, reopen) => {
      const observe = (db: Store) => architectActivity(db, "alpha");
      const persist = async (tx: Store) => {
        await tx.q.insert(tx.t.skillCursor).values({ skill: "work", key: "one", updatedAt: start });
      };
      const accept = (db: Store) => recordArchitectWork(db, "alpha", "queue", "one", persist);
      expect(await observe(reader)).toEqual(empty);
      await expect(reportArchitectIdle(reader, "alpha", 2_147_483_648)).rejects.toThrow("Invalid observation");
      expect(await reportArchitectIdle(reader, "alpha", 0)).toBe("accepted");
      expect((await observe(writer)).idle).toBe(true);
      await expect(recordArchitectWork(writer, "alpha", "queue", "one", async tx => {
        await persist(tx);
        throw new Error("abort");
      })).rejects.toThrow("abort");
      expect(await reader.q.select().from(reader.t.skillCursor)).toHaveLength(0);
      expect(await observe(reader)).toEqual({ revision: 0, idleRevision: 0, idle: true });
      expect(await accept(writer)).toBe(true);
      expect(await observe(reader)).toEqual({ revision: 1, idleRevision: 0, idle: false });
      const { revision } = await observe(reader);
      const noop = async () => {};
      expect(await recordArchitectWork(writer, "alpha", "queue", "two", noop)).toBe(true);
      expect(await reportArchitectIdle(reader, "alpha", revision)).toBe("conflict");
      expect(await observe(reader)).toEqual({ revision: 2, idleRevision: 0, idle: false });
      expect(await architectActivity(reader, "beta")).toEqual(empty);
      expect(await recordArchitectWork(reader, "beta", "queue", "one", noop)).toBe(true);
      expect(await recordArchitectWork(reader, "alpha", "other", "one", noop)).toBe(true);
      expect(await reportArchitectIdle(reader, "alpha", 3)).toBe("accepted");
      const db = await reopen();
      expect(await accept(db)).toBe(false);
      expect(await db.q.select().from(db.t.skillCursor)).toHaveLength(1);
      expect(await observe(db)).toEqual({ revision: 3, idleRevision: 3, idle: true });
      await db.q.update(db.t.architectActivity).set({ revision: 2_147_483_647 })
        .where(eq(db.t.architectActivity.team, "alpha"));
      await expect(recordArchitectWork(db, "alpha", "queue", "overflow", noop)).rejects.toThrow("Work revision exhausted");
      expect(await db.q.select().from(db.t.architectEvent).where(eq(db.t.architectEvent.transition, "overflow"))).toHaveLength(0);
      await expect(recordArchitectWork(db, "alpha", "", "two", noop)).rejects.toThrow();
      await expect(recordArchitectWork(db, "alpha", "queue", " ", noop)).rejects.toThrow();
      await expect(recordArchitectWork(db, "unknown", "queue", "one", noop)).rejects.toThrow();
    }), spawnBudget(3));

  test("hold boundaries, exact scope, transfers, atomic replacement and independent restart lock",
    () => fixture(async ({ q, t }, reader, reopen) => {
      await q.insert(t.project).values(["first", "second", "third", "foreign"].map(id => ({
        id, name: "Display " + id, kind: "side", created_at: start, team_name: id === "foreign" ? "beta" : "alpha",
      })));
      await q.insert(t.item).values(["42", "43", "44"].map(id => ({
        id, title: id, type: "task", status: "open", project_id: id === "44" ? "second" : "first",
        created_at: start, updated_at: start,
      })));
      const check = (scope?: typeof whole | typeof ticket, at = start) =>
        automationRestriction(reader, "alpha", "architect", scope, new Date(at));
      expect(await check()).toBeNull();
      await updateArchitectPolicy(reader, "alpha", { hold });
      expect(await check(undefined, "2026-12-29T09:59:59.999Z")).toBeNull();
      expect(await check()).toBe("hold");
      expect(await check(undefined, end)).toBeNull();
      expect(await check(ticket)).toBeNull();
      expect(await check({ projectId: "first" })).toBe("hold");
      expect(await check({ ...ticket, itemId: "43" })).toBe("hold");
      expect(await check(whole)).toBeNull();
      expect(await check({ ...whole, itemId: "44" })).toBeNull();
      expect(await check({ ...whole, itemId: "42" })).toBe("hold");
      expect(await automationRestriction(reader, "beta", "architect", ticket, new Date(start))).toBeNull();
      expect(await automationRestriction(reader, "alpha", "sentinel", undefined, new Date(start))).toBeNull();
      for (const invalid of ["+010000-01-01T00:00:00.000Z", "bad", "2026-02-30T00:00:00Z", end, "2027-01-01T00:00:00Z"]) {
        await expect(updateArchitectPolicy(reader, "alpha", { hold: { start: invalid, end } })).rejects.toThrow();
      }
      for (const scope of [{ projectId: "*" }, { projectId: "foreign" }, { projectId: "missing" },
        { ...ticket, itemId: "missing" }, { ...ticket, itemId: "44" }]) {
        await expect(updateArchitectPolicy(reader, "alpha", {
          restartLocked: true, hold: { start, end, exceptions: [whole, scope] },
        })).rejects.toThrow();
        expect(await check(ticket)).toBeNull();
        expect(await check()).toBe("hold");
      }
      await q.update(t.item).set({ project_id: "third" }).where(eq(t.item.id, "42"));
      await q.update(t.project).set({ team_name: "beta" }).where(eq(t.project.id, "second"));
      expect(await check(ticket)).toBe("hold");
      expect(await check(whole)).toBe("hold");
      await updateArchitectPolicy(reader, "alpha", { hold: { start, end, exceptions: [{ projectId: "third" }] }, restartLocked: true });
      expect(await check({ projectId: "third" })).toBe("restart");
      expect(await check(undefined, end)).toBe("restart");
      const db = await reopen();
      await updateArchitectPolicy(db, "alpha", { hold: null });
      expect(await automationRestriction(db, "alpha", "architect")).toBe("restart");
      await updateArchitectPolicy(db, "alpha", { restartLocked: false });
      expect(await automationRestriction(db, "alpha", "architect")).toBeNull();
    }), spawnBudget(3));

  test("deleting and recreating a team resets policy, exceptions, revisions and event keys",
    () => fixture(async ({ q, t }, db, reopen) => {
      await q.insert(t.project).values({ id: "second", name: "Display", kind: "side", team_name: "alpha", created_at: start });
      await updateArchitectPolicy(db, "alpha", { hold: { start, end, exceptions: [whole] }, restartLocked: true });
      const work = (store: Store) => recordArchitectWork(store, "alpha", "queue", "one", async () => {});
      await work(db);
      await reportArchitectIdle(db, "alpha", 1);
      const next = await reopen();
      const { q: conn, t: tables } = next;
      expect(await automationRestriction(next, "alpha", "architect", whole, new Date(start))).toBe("restart");
      await updateArchitectPolicy(next, "alpha", { restartLocked: false });
      expect(await automationRestriction(next, "alpha", "architect", whole, new Date(start))).toBeNull();
      expect(await automationRestriction(next, "alpha", "architect", undefined, new Date(start))).toBe("hold");
      await conn.delete(tables.team).where(eq(tables.team.name, "alpha"));
      await expect(architectActivity(next, "alpha")).rejects.toThrow();
      expect(await conn.select().from(tables.architectException)).toHaveLength(0);
      await conn.insert(tables.team).values({ name: "alpha", created_at: end });
      expect(await architectActivity(next, "alpha")).toEqual(empty);
      expect(await automationRestriction(next, "alpha", "architect", undefined, new Date(start))).toBeNull();
      expect(await work(next)).toBe(true);
    }), spawnBudget(3));
});
