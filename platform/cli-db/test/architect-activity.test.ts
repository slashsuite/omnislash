import { Database } from "bun:sqlite";
import { describe, expect, setSystemTime, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import {
  MAX_ARCHITECT_REVISION, architectActivity, automationRestriction, recordArchitectWork, reportArchitectIdle, updateArchitectPolicy,
} from "../../../apps/cli/src/architect-activity.ts";
import { recordStaleBuilder, tickClientKey, tickFindings } from "../../../apps/cli/src/role-tick.ts";
import { reconcileDependencyReleases } from "../../../apps/cli/src/pending-dependency-release.ts";
import { closeItem, reopenItem } from "../../../apps/cli/src/workflow.ts";
import { closeAndLand } from "../../../apps/cli/src/close.ts";
import { addLink, addTags, editItem, getItem } from "../../../apps/cli/src/items.ts";
import { DEFAULT_KEY } from "../../../apps/cli/src/refs.ts";
import { linkIssue } from "../../../apps/cli/src/tracker-link.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { applyMigrations, readMigrations } from "../../../apps/cli/src/db.ts";
import { readMigrations as pgChain, runMigrations } from "../../../apps/cli/src/db/pg/migrate.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import {
  deferArchitectMessage, listRoleMessages, markRoleMessagesRead, readArchitectMessage, recordArchitectMessage, sendRoleMessage,
} from "../../../apps/cli/src/inbox.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const start = "2026-12-29T10:00:00.000Z";
const end = "2026-12-29T11:00:00.000Z";
const ticket = { projectId: "first", itemId: "42" };
const whole = { projectId: "second" };
const hold = { start, end, exceptions: [ticket, whole] };
const empty = { revision: 0, idleRevision: null, idle: false };

const mail = {
  team: "alpha", role: "architect", kind: "message", from: "owner", body: "Check this", clientKey: "request", intent: "direct",
} as const;

async function seedProjects({ q, t }: Pick<Store, "q" | "t">) {
  await q.insert(t.project).values(["first", "second", "third", "foreign"].map(id => ({
    id, name: "Display " + id, kind: "side", created_at: start, team_name: id === "foreign" ? "beta" : "alpha",
  })));
  await q.insert(t.item).values(["42", "43", "44"].map(id => ({
    id, title: id, type: "task", status: "open", project_id: id === "44" ? "second" : "first",
    created_at: start, updated_at: start,
  })));
}

const ref = "APP-12";
const hint = { ref, stamp: `building@${start}` };
const legacyTick = {
  team: "alpha", role: "architect", kind: "message", from: "tick", ref, body: "older text",
  clientKey: tickClientKey("alpha", { ...hint, kind: "stale-builder" }),
} as const;
const launch = {
  ticket_ref: ref, item_id: ticket.itemId, repo: ticket.projectId, branch: "branch", worktree: "/tmp/fake",
  mode: "interactive", brief: "test", status: "launched", launcher: "t3", agent_id: "quiet", request_at: start, launched_at: start,
};
const register = (s: Store, at: string) => s.q.insert(s.t.agent).values({
  id: "quiet", ticket: ref, status: "working", started_at: start, heartbeat_at: at, ttl_s: 3600,
});
const pause = (s: Store) => sendRoleMessage(s, { ...legacyTick, role: "sentinel", clientKey: "conflict:1:2:loser:1" });
const activeHold = { start: "2020-01-01T00:00:00Z", end: "2099-01-01T00:00:00Z" };
const alert = (s: Store) => recordStaleBuilder(s, "alpha", hint);
async function seedLaunch(s: Store) {
  await seedProjects(s);
  await s.q.insert(s.t.itemRef).values({ ref, item_id: ticket.itemId, created_at: start });
  await s.q.insert(s.t.spinoff).values(launch);
}

// Commit on the other connection between directory capture and the write transaction.
function beforeWrite(s: Store, change: () => Promise<unknown>): Store {
  return { ...s, txn: async (what, body) => {
    await change();
    return s.txn(what, body);
  } };
}

// Intercept the actual joined read on the transaction connection. The other writer
// commits immediately before or after the statement, while the alert is uncommitted.
function aroundSnapshot(s: Store, when: "before" | "after", change: () => Promise<unknown>,
  read: "notice" | "discovery" | "release" = "notice"): Store {
  return { ...s, txn: (what, body) => s.txn(what, async tx => {
    const q = Object.create(tx.q);
    q.select = (fields: Parameters<Store["q"]["select"]>[0]) => {
      const builder = tx.q.select(fields);
      const match = read === "notice" ? fields?.notice : read === "release" ? fields?.remaining : fields?.assigned && !fields.remaining;
      if (!match) return builder;
      const from = builder.from.bind(builder);
      return { from(table: Store["t"]["spinoff"]) {
        const query = from(table);
        const execute = query.execute.bind(query);
        Object.assign(query, { execute: async () => {
          if (when === "before") await change();
          const result = await execute();
          if (when === "after") await change();
          return result;
        } });
        return query;
      } };
    };
    return body({ ...aroundSnapshot(tx, when, change, read), q });
  }) };
}

// Wait for actual contention on this transaction, without relying on a timing delay.
async function waitForBlockedWriter(tx: Store) {
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    const [row] = await tx.q.select({
      waiting: sql<boolean>`exists(select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid)))`,
    }).from(tx.t.team).limit(1);
    if (row?.waiting) return;
    await Bun.sleep(5);
  }
  throw new Error("The second writer did not wait for the first");
}

async function upgrade<M extends { tag: string }>(chain: M[], migrate: (steps: M[]) => void | Promise<void>,
  query: (sql: string) => Promise<unknown[]>) {
  const index = chain.findIndex(m => m.tag === "0053_architect_activity");
  expect(chain[index - 1]?.tag).toBe("0052_project_solo");
  await migrate(chain.slice(0, index));
  await query(`INSERT INTO project_group (name, created_at) VALUES ('alpha', '${start}')`);
  await query(`INSERT INTO role_run (team, role, t3_host, started_at, last_activity_at, successor_note)
    VALUES ('alpha', 'architect', 'local', '${start}', '${start}', 'keep')`);
  const before = await query("SELECT * FROM role_run");
  expect(chain[index + 1]?.tag).toBe("0054_architect_intent");
  await migrate(chain.slice(0, index + 1));
  await query(`INSERT INTO role_message (team, role, from_actor, kind, body, created_at)
    VALUES ('alpha', 'architect', 'owner', 'message', 'keep', '${start}')`);
  await query(`INSERT INTO archive_role_message (team, role, body, archived_at) VALUES ('alpha', 'architect', 'keep', '${start}')`);
  const [mail] = await query("SELECT * FROM role_message");
  const [archive] = await query("SELECT * FROM archive_role_message");
  expect(chain[index + 2]?.tag).toBe("0055_stale_occurrence");
  await migrate(chain.slice(0, index + 2));
  expect(chain[index + 3]?.tag).toBe("0056_pending_dependency_release");
  await migrate(chain.slice(0, index + 3));
  await migrate(chain);
  await migrate(chain);
  expect(await query("SELECT * FROM pending_dependency_release")).toEqual([]);
  expect(await query("SELECT * FROM role_run")).toEqual(before);
  expect(await query("SELECT * FROM architect_activity")).toEqual([]);
  const legacy = { architect_intent: null, project_id: null, item_id: null, stale_occurrence: null };
  expect(await query("SELECT * FROM role_message")).toEqual([{ ...mail as object, ...legacy, read_at: null }]);
  expect(await query("SELECT * FROM archive_role_message")).toEqual([{ ...archive as object, ...legacy }]);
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
      // Let the other connection commit on this event loop while the store retries contention.
      store.sqlite?.exec("PRAGMA busy_timeout = 0");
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

  const pending = (s: Store) => s.q.select().from(s.t.pendingDependencyRelease);
  const tick = (s: Store) => reconcileDependencyReleases(s, "alpha");
  const unlink = async (s: Store, source: string) => {
    await s.q.delete(s.t.itemLink).where(eq(s.t.itemLink.fromItem, source));
  };
  async function held(s: Store) {
    await seedProjects(s);
    await addLink(s, "44", "blocks", "42");
    await updateArchitectPolicy(s, "alpha", { hold: activeHold });
    await closeItem(s, "44");
    expect(await pending(s)).toHaveLength(1);
  }
  async function silent(s: Store) {
    await updateArchitectPolicy(s, "alpha", { hold: null });
    expect(await pending(s)).toEqual([]);
    for (const team of ["alpha", "beta"]) {
      expect(await reconcileDependencyReleases(s, team)).toEqual({ written: [] });
      expect((await architectActivity(s, team)).revision).toBe(0);
    }
    expect(await s.q.select().from(s.t.roleMessage)).toEqual([]);
    expect(await s.q.select().from(s.t.architectEvent)).toEqual([]);
  }

  for (const policy of ["expiry", "clear", "exception", "restart"]) {
    test(`a held close remembers the unblocked task while unrelated work runs: ${policy}`, () => fixture(async (a, b) => {
      setSystemTime(new Date(start));
      try {
        await seedLaunch(a);
        await addLink(a, "44", "blocks", "43");
        await updateArchitectPolicy(a, "alpha", policy === "restart" ? { restartLocked: true } : { hold: { start, end } });
        await closeItem(a, "44");
        const [move] = await b.q.select().from(b.t.event).where(eq(b.t.event.item_id, "44"));
        const occurrence = JSON.parse(move!.payload!).close_occurrence;
        expect(await tick(b)).toEqual({ written: [] });
        expect(await pending(b)).toMatchObject([{ close_occurrence: occurrence, source: "44", target: "43" }]);
        expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
        expect((await architectActivity(b, "alpha")).revision).toBe(0);
        if (policy === "expiry") setSystemTime(new Date(end));
        else {
          await updateArchitectPolicy(b, "alpha", { restartLocked: true, hold: policy === "exception"
            ? { start, end, exceptions: [{ projectId: "first", itemId: "43" }] } : null });
          expect(await tick(a)).toEqual({ written: [] });
          await updateArchitectPolicy(b, "alpha", { restartLocked: false });
        }
        await a.q.update(a.t.item).set({ ref: "APP-33", title: "changed" }).where(eq(a.t.item.id, "43"));
        if (policy === "clear") expect(await reportArchitectIdle(b, "alpha", 0)).toBe("accepted");
        const results = await Promise.all([tick(a), tick(b)]);
        const messages = await listRoleMessages(b, "alpha", "architect");
        expect(messages).toHaveLength(1);
        expect(results.flatMap(r => r.written)).toEqual([{ id: messages[0]!.id, kind: "dependency-release", ref: "APP-33" }]);
        expect(await tick(b)).toEqual({ written: [] });
        expect(await b.q.select().from(b.t.architectEvent)).toEqual([
          { team: "alpha", source: "dependency-release", transition: occurrence + ":43" },
        ]);
        expect(await reportArchitectIdle(b, "alpha", 0)).toBe("conflict");
        expect(await architectActivity(b, "alpha")).toMatchObject({ revision: 1, idle: false });
        expect(await pending(a)).toEqual([]);
      } finally { setSystemTime(); }
    }), spawnBudget(3));
  }

  test("a failed claim restores the pending occurrence and all work writes", () => fixture(async (a, b) => {
    await held(a);
    const before = await pending(a);
    await updateArchitectPolicy(b, "alpha", { hold: null });
    await a.q.update(a.t.architectActivity).set({ revision: MAX_ARCHITECT_REVISION });
    await expect(tick(a)).rejects.toThrow("Work revision exhausted");
    expect(await pending(b)).toEqual(before);
    expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
    expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
    expect((await architectActivity(b, "alpha")).revision).toBe(MAX_ARCHITECT_REVISION);
    await a.q.update(a.t.architectActivity).set({ revision: 0 });
    expect((await tick(b)).written).toHaveLength(1);
  }), spawnBudget(3));

  test("restricted rows rotate behind later exceptions", () => fixture(async (a, b) => {
    await seedProjects(a);
    for (let n = 0; n < 33; n++) {
      const id = String(100 + n);
      await a.q.insert(a.t.item).values({ id, type: "task", title: id, project_id: "first", status: "open",
        created_at: start, updated_at: start });
      await addLink(a, "44", "blocks", id);
    }
    await updateArchitectPolicy(a, "alpha", { hold: activeHold });
    await closeItem(a, "44");
    await updateArchitectPolicy(b, "alpha", { hold: { ...activeHold, exceptions: [{ projectId: "first", itemId: "132" }] } });
    expect((await tick(b)).written).toEqual([]);
    expect((await tick(a)).written).toMatchObject([{ ref: "132" }]);
    expect(await pending(b)).toHaveLength(32);
  }), spawnBudget(3));

  for (const reason of ["paused", "owner", "live", "stale", "transient"]) {
    test(`revalidate during the hold: ${reason}`, () => fixture(async (a, b) => {
      await held(a);
      const { q, t } = b;
      if (reason === "owner") await addTags(b, "42", ["for-owner"]);
      else if (reason === "live") await q.insert(t.spinoff).values(launch);
      else if (reason === "stale") await q.update(t.item).set({ triage: 1 }).where(eq(t.item.id, "42"));
      else await q.update(t.project).set({ status: "paused" });
      if (reason !== "transient") expect((await tick(a)).written).toEqual([]);
      await q.update(t.project).set({ status: "active" });
      await q.delete(t.itemTag);
      await q.delete(t.spinoff);
      await q.update(t.item).set({ triage: 0 });
      if (reason !== "transient") return silent(b);
      await updateArchitectPolicy(b, "alpha", { hold: null });
      expect((await tick(a)).written).toHaveLength(1);
    }), spawnBudget(3));
  }

  for (const endpoint of ["42", "44"]) for (const change of ["team", "project", "reopen"]) {
    test(`${endpoint} ${change} away and back invalidates across teams`, () => fixture(async (a, b) => {
      await seedProjects(a);
      const { q, t } = b;
      const project = endpoint === "42" ? "first" : "second";
      const sourceTeam = change === "team" && endpoint === "44" ? null : "beta";
      await q.update(t.project).set({ team_name: sourceTeam }).where(eq(t.project.id, "second"));
      await addLink(a, "44", "blocks", "42");
      await updateArchitectPolicy(a, "alpha", { hold: activeHold });
      await closeItem(a, "44");
      const [original] = await pending(b);
      expect(original).toMatchObject({ project: "first", source_project: "second", source_team: sourceTeam });
      if (change === "project") {
        for (const project_id of ["foreign", project]) await q.update(t.item).set({ project_id }).where(eq(t.item.id, endpoint));
      } else if (change === "team") {
        for (const team_name of endpoint === "42" ? ["beta", "alpha"] : ["alpha", null]) {
          await q.update(t.project).set({ team_name }).where(eq(t.project.id, project));
        }
      } else {
        if (endpoint === "42") await closeItem(b, endpoint);
        await reopenItem(b, endpoint);
        if (endpoint === "44") {
          expect(await pending(a)).toEqual([]);
          await closeItem(b, endpoint);
          expect((await pending(a))[0]!.close_occurrence).not.toBe(original!.close_occurrence);
          await updateArchitectPolicy(a, "alpha", { hold: null });
          expect((await tick(a)).written).toHaveLength(1);
          return;
        }
      }
      await silent(a);
    }), spawnBudget(3));
  }

  if (kind === "sqlite") for (const project of ["first", "second"]) {
    test(`replacing project ${project} preserves same-team edits but cancels an away and back transfer`, () => fixture(async (a, b) => {
      await held(a);
      const replace = (team: string | null) => b.sqlite!.run(
        "REPLACE INTO project (id, name, kind, created_at, group_name) VALUES (?, 'renamed', 'side', ?, ?)",
        [project, start, team],
      );
      replace("alpha");
      expect(await pending(a)).toHaveLength(1);
      replace(project === "first" ? "beta" : null);
      replace("alpha");
      await silent(a);
    }), spawnBudget(3));
  }

  if (kind === "sqlite") test("replacing the original link cannot inherit its occurrence", () => fixture(async (a, b) => {
    await held(a);
    b.sqlite!.run("INSERT OR REPLACE INTO item_link (from_item, to_item, rel_type) VALUES ('44','42','blocks')");
    await silent(a);
  }), spawnBudget(3));

  if (kind === "sqlite") test("updating a finished link over the original discards the occurrence", () => fixture(async (a, b) => {
    await held(a);
    await closeItem(b, "43");
    await addLink(b, "43", "blocks", "42");
    expect(await pending(a)).toHaveLength(1);
    b.sqlite!.run("UPDATE OR REPLACE item_link SET from_item = '44' WHERE from_item = '43'");
    await silent(a);
  }), spawnBudget(3));

  test("a new unfinished blocker earns a different release when it closes", () => fixture(async (a, b) => {
    await held(a);
    const [old] = await pending(a);
    await addLink(b, "43", "blocks", "42");
    expect(await pending(a)).toEqual([]);
    await closeItem(b, "43");
    const [fresh] = await pending(a);
    expect(fresh!.source).toBe("43");
    expect(fresh!.close_occurrence).not.toBe(old!.close_occurrence);
    await updateArchitectPolicy(a, "alpha", { hold: null });
    expect((await tick(a)).written).toHaveLength(1);
    expect(await b.q.select().from(b.t.architectEvent)).toEqual([
      { team: "alpha", source: "dependency-release", transition: fresh!.close_occurrence + ":42" },
    ]);
  }), spawnBudget(3));

  // Postgres barriers prove the second write actually waited, even if the first
  // has not yet published a candidate. SQLite runs the same serialized histories.
  async function race(a: Store, b: Store, first: (s: Store) => Promise<void>, second: (s: Store) => Promise<void>) {
    if (kind === "sqlite") { await first(a); await second(b); return; }
    const { done } = await a.txn("hold first writer", async tx => {
      await first(tx);
      const done = second(b);
      await waitForBlockedWriter(tx);
      return { done };
    });
    await done;
  }
  for (const reverse of [false, true]) {
    test(`finished blocker insertion races reopen, reverse=${reverse}`, () => fixture(async (a, b) => {
      await held(a);
      await closeItem(a, "43");
      const insert = (s: Store) => addLink(s, "43", "blocks", "42");
      const reopen = (s: Store) => reopenItem(s, "43");
      await addLink(a, "42", "blocks", "42");
      await insert(a);
      expect(await pending(b)).toHaveLength(1);
      await unlink(a, "43");
      await race(a, b, reverse ? reopen : insert, reverse ? insert : reopen);
      await unlink(b, "43");
      await silent(a);
    }), spawnBudget(3));

    for (const change of ["remove", "replace", "reblock", "reopen"]) {
      test(`${change} races guarded close, reverse=${reverse}`, () => fixture(async (a, b) => {
        await seedProjects(a);
        await updateArchitectPolicy(a, "alpha", { hold: activeHold });
        await addLink(a, "44", "blocks", "42");
        if (change === "reopen") {
          await closeItem(a, "43");
          await addLink(a, "43", "blocks", "42");
        }
        const close = (s: Store) => closeItem(s, "44");
        const mutate = async (s: Store) => {
          if (change === "remove") return unlink(s, "44");
          if (change === "reblock") return addLink(s, "43", "blocks", "42");
          if (change === "reopen") return reopenItem(s, "43");
          await s.q.update(s.t.itemLink).set({ fromItem: "43" }).where(eq(s.t.itemLink.fromItem, "44"));
        };
        await race(a, b, reverse ? mutate : close, reverse ? close : mutate);
        await unlink(b, "43");
        await addLink(b, "44", "blocks", "42");
        await silent(a);
        await reopenItem(a, "44");
        await updateArchitectPolicy(a, "alpha", { hold: activeHold });
        await close(a);
        const closes = (await a.q.select().from(a.t.event).where(eq(a.t.event.item_id, "44")))
          .map(row => JSON.parse(row.payload!)).filter(p => p.to === "done");
        expect(closes).toHaveLength(2);
        expect((await pending(b))[0]!.close_occurrence).toBe(closes[1].close_occurrence);
        await updateArchitectPolicy(a, "alpha", { hold: null });
        expect((await tick(b)).written).toHaveLength(1);
        expect(await a.q.select().from(a.t.architectEvent)).toEqual([
          { team: "alpha", source: "dependency-release", transition: closes[1].close_occurrence + ":42" },
        ]);
      }), spawnBudget(3));
    }
  }

  test("closing the last prerequisite records work even while another build runs", () => fixture(async (a, b) => {
    await seedLaunch(a);
    await addLink(a, "44", "blocks", "43");
    await reportArchitectIdle(b, "alpha", 0);
    setSystemTime(new Date(start));
    try {
      const decision = { extra: { close_occurrence: "forged", keep: true } };
      await closeItem(a, "44", decision);
      const messages = await listRoleMessages(b, "alpha", "architect");
      expect(messages).toHaveLength(1);
      expect(await readArchitectMessage(b, "alpha", messages[0]!.id)).toMatchObject({
        projectId: "first", itemId: "43", intent: "work", read_at: null, scopeState: "valid",
      });
      expect(await architectActivity(b, "alpha")).toEqual({ revision: 1, idleRevision: 0, idle: false });
      expect(await reportArchitectIdle(b, "alpha", 0)).toBe("conflict");
      await closeItem(a, "44", decision);
      await editItem(a, "43", { title: "edited" });
      await tickFindings(a, "alpha");
      expect(await b.q.select().from(b.t.architectEvent)).toHaveLength(1);
      await reopenItem(a, "44");
      await closeItem(a, "44", decision);
      const events = await b.q.select().from(b.t.architectEvent);
      const closes = (await b.q.select().from(b.t.event).where(eq(b.t.event.item_id, "44")))
        .map(row => JSON.parse(row.payload!)).filter(p => p.to === "done");
      expect(closes).toHaveLength(2);
      for (const p of closes) {
        expect(p.keep).toBe(true);
        expect(p.close_occurrence).toMatch(/^[a-f0-9-]{36}$/);
        expect(events).toContainEqual({ team: "alpha", source: "dependency-release", transition: p.close_occurrence + ":43" });
      }
      expect(events).toHaveLength(2);
      expect(new Set((await listRoleMessages(b, "alpha", "architect")).map(m => m.client_key)).size).toBe(2);
      expect((await architectActivity(b, "alpha")).revision).toBe(2);
    } finally { setSystemTime(); }
  }), spawnBudget(3));

  test("only the dependent team sees eligible tasks, including ready tasks in cycles", () => fixture(async (a, b) => {
    await seedProjects(a);
    const { q, t } = a;
    await q.update(t.item).set({ title: "secret title", ref: "APP-90", body: "secret body", project_id: "foreign" })
      .where(eq(t.item.id, "44"));
    await q.update(t.item).set({ status: "ready", queue_rank: 99 }).where(eq(t.item.id, "43"));
    await q.update(t.project).set({ status: "paused" }).where(eq(t.project.id, "third"));
    await q.insert(t.project).values({ id: "solo", name: "Solo", kind: "side", created_at: start });
    const excluded = [
      { id: "closed", status: "done" }, { id: "stamped", closed_at: start }, { id: "busy", status: "in_progress" },
      { id: "blocked", status: "blocked" }, { id: "inbox", triage: 1 }, { id: "other", type: "decision" },
      { id: "held", project_id: "third" }, { id: "alone", project_id: "solo" }, { id: "none", project_id: null },
      { id: "waiting" }, { id: "review" }, { id: "building" }, { id: "more" }, { id: "legacy", ref: "APP-20" }, { id: "renamed" },
    ];
    await q.insert(t.item).values([...excluded, { id: "unrelated" }].map(row => ({
      title: row.id, type: "task", status: "open", project_id: "first", created_at: start, updated_at: start, ...row,
    })));
    await addTags(a, "waiting", ["needs-owner"]);
    await addTags(a, "review", ["for-owner"]);
    await q.insert(t.itemRef).values([{ ref: "APP-19", item_id: "renamed", created_at: start }, { ref, item_id: "42", created_at: start }]);
    await q.insert(t.spinoff).values([
      { ...launch, item_id: "building" }, // A recorded ID wins over a stale ref for another task.
      { ...launch, item_id: null, ticket_ref: "APP-20" },
      { ...launch, item_id: null, ticket_ref: "app-19" },
    ]);
    for (const target of ["42", "43", "44", ...excluded.map(r => r.id)]) await addLink(a, "44", "blocks", target);
    await addLink(a, "42", "blocks", "44");
    await addLink(a, "42", "blocks", "42");
    await addLink(a, "unrelated", "blocks", "more");
    await addLink(a, "unrelated", "related", "42");
    await addLink(a, "44", "related", "unrelated");
    await addLink(a, "stamped", "blocks", "42");
    await addLink(a, "closed", "blocks", "43");
    await closeItem(a, "44", { note: "secret note", actor: "secret actor" });
    const messages = await listRoleMessages(b, "alpha", "architect");
    expect(messages.map(m => m.ref).sort((x, y) => (x ?? "").localeCompare(y ?? ""))).toEqual(["42", "43"]);
    expect(JSON.stringify(messages)).not.toMatch(/secret|foreign|APP-90/);
    expect(await listRoleMessages(b, "beta", "architect")).toEqual([]);
    expect(await architectActivity(b, "beta")).toEqual(empty);
    expect((await architectActivity(b, "alpha")).revision).toBe(2);
    expect(await b.q.select().from(t.architectEvent)).toHaveLength(2);
    expect((await getItem(b, "42"))?.updated_at).toBe(start);
  }), spawnBudget(3));

  test("holds use the dependent scope and restart overrides both kinds of exception", () => fixture(async (a, b) => {
    await seedProjects(a);
    for (const id of ["42", "43"]) await addLink(a, "44", "blocks", id);
    const window = { start: "2000-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" };
    for (const [exceptions, restartLocked, expected] of [
      [[whole], false, []], [[ticket], false, ["42"]], [[{ projectId: "first" }], false, ["42", "42", "43"]],
      [[ticket, { projectId: "first" }], true, ["42", "42", "43"]],
    ] as const) {
      await updateArchitectPolicy(b, "alpha", { hold: { ...window, exceptions }, restartLocked });
      await closeItem(a, "44");
      expect((await listRoleMessages(b, "alpha", "architect")).map(m => m.ref).sort((x, y) => (x ?? "").localeCompare(y ?? ""))).toEqual([...expected]);
      expect(await b.q.select().from(b.t.architectEvent)).toHaveLength(expected.length);
      expect((await architectActivity(b, "alpha")).revision).toBe(expected.length);
      await reopenItem(a, "44");
    }
  }), spawnBudget(3));

  test("already finished legacy sources cannot manufacture releases or close identities", () => fixture(async (a, b) => {
    await seedProjects(a);
    await addLink(a, "44", "blocks", "42");
    for (const [status, closed_at] of [["merged", null], ["open", start], ["blocked", start], ["done", null]] as const) {
      await a.q.update(a.t.item).set({ status, closed_at }).where(eq(a.t.item.id, "44"));
      await closeItem(a, "44", { extra: { close_occurrence: "forged" } });
    }
    await a.q.update(a.t.item).set({ type: "roadmap", status: "archived", closed_at: null }).where(eq(a.t.item.id, "44"));
    await expect(closeItem(a, "44")).rejects.toThrow("not valid");
    const decisions = await b.q.select().from(b.t.event);
    expect(decisions).toHaveLength(3);
    expect(JSON.stringify(decisions)).not.toContain("close_occurrence");
    expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
    expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
    expect(await tick(b)).toEqual({ written: [] });
  }), spawnBudget(3));

  test("failure after the first release rolls back both messages, the decision and the blocked close", () => fixture(async (a, b) => {
    await seedProjects(a);
    await a.q.update(a.t.item).set({ status: "blocked", block_reason: "wait", triage: 1 }).where(eq(a.t.item.id, "44"));
    for (const id of ["42", "43"]) await addLink(a, "44", "blocks", id);
    await a.q.insert(a.t.architectActivity).values({ team: "alpha", revision: MAX_ARCHITECT_REVISION - 1 });
    await expect(closeAndLand(a, "44")).rejects.toThrow("Work revision exhausted");
    expect(await getItem(b, "44")).toMatchObject({ status: "blocked", block_reason: "wait", triage: 1, closed_at: null });
    expect(await b.q.select().from(b.t.event)).toEqual([]);
    expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
    expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
    expect((await architectActivity(b, "alpha")).revision).toBe(MAX_ARCHITECT_REVISION - 1);
  }), spawnBudget(3));

  if (kind === "postgres") {
    test("a lock inversion aborts a whole writer and a fresh retry invalidates the release", () => fixture(async (a, b) => {
      await held(a);
      await closeItem(a, "43");
      await addLink(a, "43", "blocks", "42");
      // Hold the target first, then wait for the reopening writer to own the
      // blocker. Inserting the reciprocal edge must lock that blocker too.
      const insert = async (tx: Store) => {
        await tx.q.update(tx.t.item).set({ title: "committed" }).where(eq(tx.t.item.id, "42"));
        await addLink(tx, "42", "blocks", "43");
      };
      const reopen = () => reopenItem(b, "43");
      let second!: Promise<unknown>;
      const first = await a.txn("invert the item locks", async tx => {
        await tx.q.update(tx.t.item).set({ title: "temporary" }).where(eq(tx.t.item.id, "42"));
        second = reopen().catch(error => error);
        await waitForBlockedWriter(tx);
        await insert(tx);
      }).catch(error => error);
      const other = await second;
      expect([first, other].filter(Boolean)).toHaveLength(1);
      const failure = first ?? other;
      expect(failure.cause?.errno ?? failure.errno).toBe("40P01");
      expect((await getItem(a, "42"))!.title).toBe(first ? "42" : "committed");
      expect((await getItem(a, "43"))!.status).toBe(other ? "done" : "open");
      expect(await a.q.select().from(a.t.itemLink).where(eq(a.t.itemLink.fromItem, "42"))).toHaveLength(first ? 0 : 1);
      expect(await a.q.select().from(a.t.event).where(eq(a.t.event.item_id, "43"))).toHaveLength(other ? 1 : 2);
      expect(await pending(a)).toHaveLength(other ? 1 : 0);
      if (first) await a.txn("retry insert", insert);
      else await reopen();
      await unlink(a, "43");
      await silent(a);
    }), spawnBudget(3));

    for (const first of ["43", "44"]) {
      test(`two closes serialize with ${first} first while an unrelated build remains live`, () => fixture(async (a, b) => {
        await seedLaunch(a);
        await a.q.insert(a.t.item).values({ id: "45", type: "task", title: "later", project_id: "first",
          status: "open", created_at: start, updated_at: start });
        for (const id of ["43", "44"]) await addLink(a, id, "blocks", "45");
        const second = first === "43" ? "44" : "43";
        const { pending } = await a.txn("hold the first close", async tx => {
          await closeItem(tx, first);
          expect(await tx.q.select().from(tx.t.architectEvent)).toEqual([]);
          const pending = closeItem(b, second);
          await waitForBlockedWriter(tx);
          return { pending };
        });
        await pending;
        const [move] = await a.q.select().from(a.t.event).where(eq(a.t.event.item_id, second));
        expect(await a.q.select().from(a.t.architectEvent)).toEqual([
          { team: "alpha", source: "dependency-release", transition: JSON.parse(move!.payload!).close_occurrence + ":45" },
        ]);
        expect(await listRoleMessages(a, "alpha", "architect")).toHaveLength(1);
        expect((await architectActivity(a, "alpha")).revision).toBe(1);
      }), spawnBudget(3));
    }

    for (const graph of ["reciprocal", "overlap"]) {
      test(`simultaneous ${graph} closes complete without deadlock`, () => fixture(async (a, b) => {
        await seedProjects(a);
        if (graph === "reciprocal") {
          await addLink(a, "42", "blocks", "43");
          await addLink(a, "43", "blocks", "42");
        } else {
          await a.q.insert(a.t.item).values({ id: "45", type: "task", title: "other team", project_id: "foreign",
            status: "open", created_at: start, updated_at: start });
          for (const [source, target] of [["42", "44"], ["43", "45"], ["42", "45"], ["43", "44"]] as const) {
            await addLink(a, source, "blocks", target);
          }
        }
        let arrived = 0;
        let resume!: () => void;
        const both = new Promise<void>(resolve => { resume = resolve; });
        const race = (s: Store, id: string) => closeItem(aroundSnapshot(s, "after", async () => {
          if (++arrived === 2) resume();
          await both;
        }, "discovery"), id);
        await Promise.all([race(a, "42"), race(b, "43")]);
        expect(arrived).toBe(2);
        expect((await getItem(a, "42"))?.status).toBe("done");
        expect((await getItem(a, "43"))?.status).toBe("done");
        expect((await architectActivity(a, "alpha")).revision).toBe(1);
        expect((await architectActivity(a, "beta")).revision).toBe(graph === "overlap" ? 1 : 0);
      }), spawnBudget(3));
    }

    for (const when of ["before", "after"] as const) {
      for (const change of ["owner", "launch"] as const) {
        test(`${change} committed ${when} the release snapshot`, () => fixture(async (a, b) => {
          await seedProjects(a);
          await addLink(a, "44", "blocks", "42");
          let reads = 0;
          const racing = aroundSnapshot(a, when, async () => {
            if (++reads > 1) return;
            switch (change) {
              case "owner": {
                // Isolate the tag insert. addTags also touches the locked item.
                const [tag] = await b.q.insert(b.t.tag).values({ name: "needs-owner" }).returning();
                return b.q.insert(b.t.itemTag).values({ itemId: "42", tagId: tag!.id });
              }
              case "launch": return b.q.insert(b.t.spinoff).values(launch);
            }
          }, "release");
          await closeItem(racing, "44");
          expect(reads).toBe(1);
          const count = Number(when === "after");
          expect(await listRoleMessages(b, "alpha", "architect")).toHaveLength(count);
          expect(await b.q.select().from(b.t.architectEvent)).toHaveLength(count);
          expect(await b.q.select().from(b.t.event).where(eq(b.t.event.item_id, "44"))).toHaveLength(1);
        }), spawnBudget(3));
      }

      for (const transfer of ["team", "project"]) {
        test(`${transfer} transfer ${when} the release snapshot`, () => fixture(async (a, b) => {
          await seedProjects(a);
          await addLink(a, "44", "blocks", "42");
          const move = async () => transfer === "team"
            ? b.q.update(b.t.project).set({ team_name: "beta" }).where(eq(b.t.project.id, "first"))
            : b.q.update(b.t.item).set({ project_id: "foreign" }).where(eq(b.t.item.id, "42"));
          if (when === "before") {
            let attempts = 0;
            await closeItem(aroundSnapshot(a, "after", async () => {
              if (++attempts === 1) await move();
            }, "discovery"), "44");
            expect(attempts).toBe(2);
          } else {
            const { pending } = await a.txn("close before transfer", async tx => {
              await closeItem(tx, "44");
              const pending = move();
              await waitForBlockedWriter(tx);
              return { pending };
            });
            await pending;
          }
          expect(await b.q.select().from(b.t.roleMessage)).toMatchObject([{
            team: when === "before" ? "beta" : "alpha", project_id: when === "before" && transfer === "project" ? "foreign" : "first",
            item_id: "42",
          }]);
          expect(await b.q.select().from(b.t.event)).toHaveLength(1);
          expect(await b.q.select().from(b.t.architectEvent)).toHaveLength(1);
        }), spawnBudget(3));
      }
    }

    test("repeated edge drift aborts the entire close after three attempts", () => fixture(async (a, b) => {
      await seedProjects(a);
      await addLink(a, "44", "blocks", "42");
      let attempts = 0;
      const racing = aroundSnapshot(a, "after", async () => {
        if (++attempts % 2) await b.q.delete(b.t.itemLink).where(eq(b.t.itemLink.fromItem, "44"));
        else await addLink(b, "44", "blocks", "42");
      }, "discovery");
      await expect(closeAndLand(racing, "44")).rejects.toThrow("Retry the close");
      expect(attempts).toBe(3);
      expect(await getItem(b, "44")).toMatchObject({ status: "open", closed_at: null });
      for (const table of [b.t.event, b.t.architectActivity, b.t.architectEvent, b.t.roleMessage]) {
        expect(await b.q.select().from(table)).toEqual([]);
      }
    }), spawnBudget(3));
  }

  test("a stale heartbeat writes once, invalidates idle and rearms only on another stale beat",
    () => fixture(async (a, b) => {
      await seedLaunch(a);
      await register(a, start);
      expect(await reportArchitectIdle(a, "alpha", 0)).toBe("accepted");
      const abort: Store = { ...a, txn: (what, body) => a.txn(what, async tx => {
        await body(tx);
        expect(await listRoleMessages(tx, "alpha", "architect")).toHaveLength(1);
        throw new Error("abort alert");
      }) };
      await expect(alert(abort)).rejects.toThrow("abort alert");
      expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
      expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
      expect((await architectActivity(b, "alpha")).idle).toBe(true);
      const ids = await Promise.all([alert(a), alert(b)]);
      expect(ids.filter(id => id !== null)).toHaveLength(1);
      const [message] = await listRoleMessages(b, "alpha", "architect");
      expect(await readArchitectMessage(b, "alpha", message!.id)).toMatchObject({
        ...ticket, scopeState: "valid", intent: "work", read_at: null, client_key: legacyTick.clientKey, ref,
      });
      expect(ids).toContain(message!.id);
      expect(await b.q.select().from(b.t.architectEvent)).toEqual([{ team: "alpha", source: "stale-builder", transition: `1@${start}` }]);
      expect(await architectActivity(a, "alpha")).toEqual({ revision: 1, idleRevision: 0, idle: false });
      expect(await reportArchitectIdle(b, "alpha", 0)).toBe("conflict");
      expect(await reportArchitectIdle(b, "alpha", 1)).toBe("accepted");
      await a.q.update(a.t.item).set({ title: "Edited" });
      const later = (await tickFindings(a, "alpha", new Date("2030-01-01T00:00:00Z")))[0]!;
      expect(later.body).not.toEqual(message!.body);
      expect(await recordStaleBuilder(b, "alpha", later)).toBeNull();
      expect((await architectActivity(a, "alpha")).idle).toBe(true);
      const old = await sendRoleMessage(a, legacyTick);
      expect(old.created).toBe(false);
      expect(old.message.id).toBe(message!.id);
      const fresh = new Date().toISOString();
      await a.q.update(a.t.agent).set({ heartbeat_at: fresh });
      expect(await alert(b)).toBeNull();
      expect(await recordStaleBuilder(b, "alpha", { ref, stamp: `building@${fresh}` })).toBeNull();
      await a.q.update(a.t.agent).set({ heartbeat_at: end });
      expect(await alert(b)).toBeNull();
      const next = () => recordStaleBuilder(b, "alpha", { ref, stamp: `building@${end}` });
      expect(await next()).toBeNumber();
      expect(await next()).toBeNull();
      expect(await architectActivity(b, "alpha")).toEqual({ revision: 2, idleRevision: 1, idle: false });
      expect(await listRoleMessages(b, "alpha", "architect")).toHaveLength(2);
    }), spawnBudget(3));

  for (const release of ["clear", "exception"] as const) {
    test(`held stale alert counts once on ${release} across reconnect and competing retries`, () => fixture(async (a, b, reopen) => {
      await seedLaunch(a);
      if (release === "clear") await register(a, start);
      await updateArchitectPolicy(a, "alpha", { hold: activeHold });
      const id = await alert(a);
      expect(id).toBeNumber();
      const messages = await listRoleMessages(b, "alpha", "architect");
      expect(messages).toHaveLength(1);
      expect(await readArchitectMessage(b, "alpha", id!)).toMatchObject({
        intent: null, projectId: null, itemId: null, scopeState: "legacy",
      });
      expect(await reportArchitectIdle(b, "alpha", 0)).toBe("accepted");
      expect(await alert(b)).toBeNull();
      await updateArchitectPolicy(a, "alpha", {
        hold: release === "clear" ? null : { ...activeHold, exceptions: [ticket] }, restartLocked: true,
      });
      expect(await alert(b)).toBeNull();
      expect((await architectActivity(b, "alpha")).idle).toBe(true);
      await updateArchitectPolicy(a, "alpha", { restartLocked: false });
      expect(await Promise.all([alert(a), alert(b)])).toEqual([null, null]);
      expect(await architectActivity(b, "alpha")).toEqual({ revision: 1, idleRevision: 0, idle: false });
      expect(await reportArchitectIdle(a, "alpha", 0)).toBe("conflict");
      expect(await reportArchitectIdle(b, "alpha", 1)).toBe("accepted");
      const db = await reopen();
      expect(await alert(db)).toBeNull();
      expect(await architectActivity(db, "alpha")).toEqual({ revision: 1, idleRevision: 1, idle: true });
      expect(await listRoleMessages(db, "alpha", "architect", { all: true })).toEqual(messages);
      expect(await readArchitectMessage(db, "alpha", id!)).toEqual({
        ...messages[0]!, ...ticket, intent: "work", scopeState: "valid",
      });
      expect(await db.q.select().from(db.t.architectEvent)).toEqual([{ team: "alpha", source: "stale-builder", transition: `1@${start}` }]);
    }), spawnBudget(3));
  }

  for (const action of ["read", "withdraw"] as const) {
    test(`${action} wins a race with promotion without advancing the revision`, () => fixture(async (a, b) => {
      await seedLaunch(a);
      await updateArchitectPolicy(a, "alpha", { hold: activeHold });
      const id = await alert(a);
      await updateArchitectPolicy(a, "alpha", { hold: null });
      const change = async () => {
        if (action === "read") await markRoleMessagesRead(b, "alpha", "architect", [id!], "run");
        else await b.q.update(b.t.roleMessage).set({ withdrawn_at: end });
      };
      // SQLite serializes writes before observation. PostgreSQL can lose the claim after it.
      expect(await alert(kind === "postgres" ? aroundSnapshot(a, "after", change) : beforeWrite(a, change))).toBeNull();
      expect(await alert(b)).toBeNull();
      expect(await listRoleMessages(a, "alpha", "architect")).toEqual([]);
      expect(await readArchitectMessage(b, "alpha", id!)).toMatchObject({ intent: null, scopeState: "legacy" });
      expect(await architectActivity(a, "alpha")).toEqual(empty);
      expect(await a.q.select().from(a.t.architectEvent)).toEqual([]);
    }), spawnBudget(3));
  }

  test("a failed promotion rolls back the claim, event and revision together", () => fixture(async (a, b) => {
    await seedLaunch(a);
    await updateArchitectPolicy(a, "alpha", { restartLocked: true });
    const id = await alert(a);
    const before = await b.q.select().from(b.t.roleMessage);
    await updateArchitectPolicy(a, "alpha", { restartLocked: false });
    const abort: Store = { ...a, txn: (what, body) => a.txn(what, async tx => {
      await body(tx);
      expect((await readArchitectMessage(tx, "alpha", id!))?.intent).toBe("work");
      throw new Error("abort promotion");
    }) };
    await expect(alert(abort)).rejects.toThrow("abort promotion");
    expect(await b.q.select().from(b.t.roleMessage)).toEqual(before);
    expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
    expect(await architectActivity(b, "alpha")).toEqual(empty);
    expect(await alert(b)).toBeNull();
    expect((await architectActivity(a, "alpha")).revision).toBe(1);
    expect(await a.q.select().from(a.t.roleMessage)).toMatchObject([{ id, stale_occurrence: null }]);
  }), spawnBudget(3));

  test("promotion checks the original occurrence, ownership and scope at observation", () => fixture(async (a, b) => {
    await seedLaunch(a);
    await register(a, start);
    await updateArchitectPolicy(a, "alpha", { hold: activeHold });
    const id = await alert(a);
    await updateArchitectPolicy(a, "alpha", { hold: null });
    const { q, t } = b;
    async function pending() {
      expect(await alert(a)).toBeNull();
      expect((await architectActivity(b, "alpha")).revision).toBe(0);
    }
    await q.update(t.project).set({ team_name: "beta" }).where(eq(t.project.id, "first"));
    await pending();
    await q.update(t.project).set({ team_name: "alpha", status: "paused" }).where(eq(t.project.id, "first"));
    await pending();
    await q.update(t.project).set({ status: "active" });
    await q.update(t.item).set({ project_id: "second" }).where(eq(t.item.id, "42"));
    await q.update(t.spinoff).set({ repo: "second" });
    await pending();
    await q.update(t.item).set({ project_id: "first" }).where(eq(t.item.id, "42"));
    await q.update(t.spinoff).set({ repo: "first", item_id: "43" });
    await q.update(t.itemRef).set({ item_id: "43" });
    await pending();
    await q.update(t.itemRef).set({ item_id: "42" });
    await q.update(t.spinoff).set({ item_id: "42", verdict: "needs-human" });
    await pending();
    await q.update(t.spinoff).set({ verdict: null, status: "landed" });
    await pending();
    await q.update(t.spinoff).set({ status: "launched", launched_at: end });
    await pending();
    await q.update(t.spinoff).set({ launched_at: start });
    await q.update(t.agent).set({ heartbeat_at: end });
    await pending();
    await q.delete(t.agent); // Same key via launch time, but no heartbeat.
    await pending();
    await register(b, start);
    await q.insert(t.spinoff).values({ ...launch, branch: "other" });
    await pending();
    await q.delete(t.spinoff).where(eq(t.spinoff.branch, "other"));
    await pause(b);
    await pending();
    await sendRoleMessage(b, { ...legacyTick, role: "sentinel", clientKey: "resume:1:2:1" });
    // A fully restored assignment is indistinguishable from continuous ownership.
    expect(await alert(a)).toBeNull();
    expect((await readArchitectMessage(b, "alpha", id!))?.intent).toBe("work");
    expect((await architectActivity(b, "alpha")).revision).toBe(1);
  }), spawnBudget(3));

  test("a forged key, malformed binding or replacement row cannot inherit a held alert", () => fixture(async (a, b) => {
    await seedLaunch(a);
    await updateArchitectPolicy(a, "alpha", { hold: activeHold });
    const { q, t } = b;
    const forged = { ...legacyTick, stale_occurrence: "fake", staleOccurrence: "fake" };
    await sendRoleMessage(a, forged);
    expect(await alert(a)).toBeNull();
    expect(await q.select().from(t.roleMessage)).toMatchObject([{ stale_occurrence: null }]);
    await updateArchitectPolicy(a, "alpha", { hold: null });
    expect(await alert(a)).toBeNull();
    await q.delete(t.roleMessage);
    await updateArchitectPolicy(a, "alpha", { hold: activeHold });
    await alert(a);
    const [held] = await q.select().from(t.roleMessage);
    const binding = held!.stale_occurrence!;
    expect(binding).toBeString();
    await updateArchitectPolicy(a, "alpha", { hold: null });
    for (const stale_occurrence of ["{", binding.replace(/^\[1,/, "[2,")]) {
      await q.update(t.roleMessage).set({ stale_occurrence });
      expect(await alert(a)).toBeNull();
    }
    await q.update(t.roleMessage).set({ stale_occurrence: binding });
    await q.delete(t.spinoff);
    await q.insert(t.spinoff).values(launch);
    expect(await alert(a)).toBeNull();
    expect(await architectActivity(a, "alpha")).toEqual(empty);
    expect(await q.select().from(t.architectEvent)).toEqual([]);
  }), spawnBudget(3));

  test("read legacy mail stays ordinary and unrelated key conflicts fail",
    () => fixture(async (a, b) => {
      await seedLaunch(a);
      const old = await sendRoleMessage(a, legacyTick);
      await markRoleMessagesRead(a, "alpha", "architect", [old.message.id], "first");
      expect(await alert(b)).toBeNull();
      expect(await readArchitectMessage(a, "alpha", old.message.id)).toMatchObject({
        scopeState: "legacy", intent: null, read_by: "first", body: legacyTick.body,
      });
      await a.q.update(a.t.roleMessage).set({ ref: "unrelated" });
      await expect(alert(b)).rejects.toThrow("Message key conflict");
      expect(await architectActivity(a, "alpha")).toEqual(empty);
      expect(await a.q.select().from(a.t.architectEvent)).toEqual([]);
    }), spawnBudget(3));

  test("stale observations refuse transfer, ambiguous rows, lost identity, checkout drift and open yields",
    () => fixture(async (a, b) => {
      await seedLaunch(a);
      const { q, t } = b;
      expect(await alert(beforeWrite(a, () => setConfig(b, "repo_checkouts", '{"first":"/elsewhere"}')))).toBeNull();
      await q.update(t.itemRef).set({ item_id: "43" });
      expect(await alert(a)).toBeNull();
      await q.update(t.itemRef).set({ item_id: "42" });
      await q.update(t.item).set({ project_id: "second" }).where(eq(t.item.id, "42"));
      expect(await alert(a)).toBeNull();
      await q.update(t.item).set({ project_id: "first" }).where(eq(t.item.id, "42"));
      await q.update(t.project).set({ team_name: "beta" }).where(eq(t.project.id, "first"));
      expect(await alert(a)).toBeNull();
      await q.update(t.project).set({ team_name: "alpha" }).where(eq(t.project.id, "first"));
      await q.update(t.project).set({ name: "first" }).where(eq(t.project.id, "second"));
      expect(await alert(a)).toBeNull();
      await q.update(t.project).set({ name: "other" }).where(eq(t.project.id, "second"));
      await q.insert(t.spinoff).values({ ...launch, branch: "duplicate" });
      expect(await alert(a)).toBeNull();
      await q.delete(t.spinoff).where(eq(t.spinoff.branch, "duplicate"));
      await pause(b);
      expect(await alert(a)).toBeNull();
      await sendRoleMessage(b, { ...legacyTick, role: "sentinel", clientKey: "resume:1:2:1" });
      expect(await alert(beforeWrite(a, async () => { await q.delete(t.spinoff); }))).toBeNull();
      await q.insert(t.spinoff).values(launch);
      await q.delete(t.item).where(eq(t.item.id, "42"));
      expect(await alert(a)).toBeNull();
      expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
      expect(await q.select().from(t.architectActivity)).toEqual([]);
    }), spawnBudget(3));

  test("issue and ticket path claims resolve independently of the recorded ID", () => fixture(async (a, b) => {
    await seedLaunch(a);
    const { q, t } = a;
    await setConfig(a, "wayfinder_repo", "sample/repo");
    const issue = { repo: "Sample/Repo", number: 12 };
    const submit = (ref: string) => recordStaleBuilder(b, "alpha", { ...hint, ref });
    await q.update(t.spinoff).set({ ticket_ref: "#12" });
    await linkIssue(a, "42", issue);
    await linkIssue(a, "43", issue);
    expect(await submit("#12")).toBeNull();
    await q.delete(t.linearRef).where(eq(t.linearRef.item_id, "43"));
    expect(await submit("#12")).toBeNumber();
    await q.update(t.spinoff).set({ ticket_ref: "43", launched_at: end });
    await q.update(t.item).set({ body: "wayfinder/tickets/43-task.md" }).where(eq(t.item.id, "42"));
    expect(await recordStaleBuilder(b, "alpha", { ref: "43", stamp: `building@${end}` })).toBeNumber();
    expect((await architectActivity(a, "alpha")).revision).toBe(2);
  }), spawnBudget(3));

  test("legacy, waiting, inactive and restricted rows keep ordinary mail, exceptions allow work unless restart is locked",
    () => fixture(async (a, b) => {
      await seedLaunch(a);
      const { q, t } = a;
      let n = 0;
      async function check(intent: "work" | null) {
        const at = new Date(Date.parse(start) + ++n).toISOString();
        await q.update(t.spinoff).set({ launched_at: at });
        const id = await recordStaleBuilder(b, "alpha", { ref, stamp: `building@${at}` });
        expect(id).toBeNumber();
        expect(await readArchitectMessage(a, "alpha", id!)).toMatchObject({
          intent, scopeState: intent ? "valid" : "legacy", body: expect.stringContaining("no builder has checked in"),
        });
      }
      await q.update(t.spinoff).set({ repo: "Display first" });
      await check(null);
      await q.update(t.spinoff).set({ repo: "first", item_id: null });
      await check(null);
      await q.update(t.spinoff).set({ item_id: "42", verdict: "needs-human" });
      await check(null);
      await q.update(t.spinoff).set({ verdict: null });
      await q.delete(t.itemRef);
      await check(null);
      await q.insert(t.itemRef).values({ ref, item_id: "42", created_at: start });
      await q.update(t.project).set({ status: "paused" });
      await check(null);
      await q.update(t.project).set({ status: "active" });
      expect((await q.select().from(t.roleMessage)).every(m => m.stale_occurrence === null)).toBe(true);
      await updateArchitectPolicy(a, "alpha", { hold: { ...activeHold, exceptions: [whole] } });
      await check(null);
      await updateArchitectPolicy(a, "alpha", { hold: { ...activeHold, exceptions: [ticket] }, restartLocked: true });
      await check(null);
      expect(await architectActivity(b, "alpha")).toEqual(empty);
      await updateArchitectPolicy(a, "alpha", { restartLocked: false });
      await check("work");
      await updateArchitectPolicy(a, "alpha", { hold: { ...activeHold, exceptions: [{ projectId: "first" }] } });
      await check("work");
      expect((await architectActivity(b, "alpha")).revision).toBe(2);
    }), spawnBudget(3));

  for (const change of ["register", "pause"] as const) for (const when of ["before", "after"] as const) {
    test(`${change} committed ${when} the stale observation`, () => fixture(async (a, b) => {
      await seedLaunch(a);
      const write = () => change === "register" ? Promise.resolve(register(b, new Date().toISOString())) : pause(b);
      // SQLite's BEGIN IMMEDIATE admits the other connection only outside this transaction.
      const id = kind === "postgres" ? await alert(aroundSnapshot(a, when, write))
        : await alert(when === "before" ? beforeWrite(a, write) : a);
      if (kind === "sqlite" && when === "after") await write();
      if (when === "before") expect(id).toBeNull();
      else expect(id).toBeNumber();
      expect(await alert(b)).toBeNull();
      const count = when === "before" ? 0 : 1;
      expect(await listRoleMessages(a, "alpha", "architect")).toHaveLength(count);
      expect(await a.q.select().from(a.t.architectEvent)).toHaveLength(count);
      expect((await architectActivity(a, "alpha")).revision).toBe(count);
    }), spawnBudget(3));
  }

  if (kind === "postgres") for (const change of ["project", "alias", "mapping", "issue", "tracker", "path", "number"]) {
    test(`a resume cannot combine with outdated ${change} evidence`, () => fixture(async (a, b) => {
      await seedLaunch(a);
      await pause(b);
      const issue = { repo: "sample/repo", number: 12 };
      const original = change === "issue" || change === "tracker" ? "#12"
        : change === "path" || change === "number" ? "42" : ref;
      await b.q.update(b.t.spinoff).set({ ticket_ref: original });
      if (change === "alias") await b.q.delete(b.t.itemRef);
      if (change === "issue") await setConfig(b, "wayfinder_repo", issue.repo);
      if (change === "tracker") await linkIssue(b, "43", issue);
      const racing = aroundSnapshot(a, "before", async () => {
        if (change === "issue") await linkIssue(b, "43", issue);
        if (change === "tracker") await setConfig(b, "wayfinder_repo", issue.repo);
        if (change === "path") await b.q.update(b.t.item).set({ body: "wayfinder/tickets/42-task.md" }).where(eq(b.t.item.id, "43"));
        if (change === "number") await b.q.insert(b.t.itemRef).values({ ref: `${DEFAULT_KEY}-42`, item_id: "43", created_at: start });
        if (change === "project") await b.q.update(b.t.project).set({ name: "first" }).where(eq(b.t.project.id, "second"));
        if (change === "alias") await b.q.insert(b.t.itemRef).values({ ref, item_id: "43", created_at: start });
        if (change === "mapping") await setConfig(b, "repo_checkouts", '{"first":"/new"}');
        await sendRoleMessage(b, { ...legacyTick, role: "sentinel", clientKey: "resume:1:2:1" });
      });
      expect(await recordStaleBuilder(racing, "alpha", { ...hint, ref: original })).toBeNull();
      expect(await listRoleMessages(b, "alpha", "sentinel")).toHaveLength(2);
      expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
      expect(await b.q.select().from(b.t.architectActivity)).toEqual([]);
    }), spawnBudget(3));
  }

  if (kind === "postgres") for (const role of ["architect", "sentinel"] as const) {
    test(`a concurrent ${role} insertion wins the stale key without a revision`, () => fixture(async (a, b) => {
      await seedLaunch(a);
      const racing = aroundSnapshot(a, "after", () => sendRoleMessage(b, { ...legacyTick, role }));
      if (role === "architect") expect(await alert(racing)).toBeNull();
      else await expect(alert(racing)).rejects.toThrow("Message key conflict");
      expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
      expect(await b.q.select().from(b.t.architectActivity)).toEqual([]);
      expect(await listRoleMessages(b, "alpha", role)).toMatchObject([{ from_actor: "tick", body: legacyTick.body }]);
    }), spawnBudget(3));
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

  test("deferred mail keeps its intent under a hold and only exact retries reuse a key",
    () => fixture(async (a, b, reopen) => {
      await seedProjects(a);
      await updateArchitectPolicy(a, "alpha", { hold: { start, end } });
      await reportArchitectIdle(a, "alpha", 0);
      const scoped = { ...mail, ...ticket };
      const first = await deferArchitectMessage(a, scoped);
      expect(first.created).toBe(true);
      expect(await deferArchitectMessage(b, scoped)).toEqual({ ...first, created: false });
      for (const change of [
        { from: "other" }, { kind: "handoff" },
        { ref: "APP-12" }, { body: "different" }, { intent: "planning" }, { itemId: "43" },
      ] as const) {
        await expect(deferArchitectMessage(b, { ...scoped, ...change })).rejects.toThrow("Message key conflict");
      }
      await expect(deferArchitectMessage(b, mail)).rejects.toThrow("Message key conflict");
      const team = { ...mail, clientKey: "team" };
      await deferArchitectMessage(a, team);
      await expect(deferArchitectMessage(b, { ...team, team: "beta" })).rejects.toThrow("Message key conflict");
      await expect(deferArchitectMessage(b, { ...team, ...whole })).rejects.toThrow("Message key conflict");
      await expect(recordArchitectMessage(b, "queue", "new", scoped)).rejects.toThrow("Message key conflict");
      const plan = await deferArchitectMessage(a, { ...scoped, intent: "planning", clientKey: "plan" });
      for (const intent of ["routine", "work", "planning", "direct"] as const) {
        const { message } = await deferArchitectMessage(a, { ...mail, intent, clientKey: intent });
        expect(await readArchitectMessage(b, "alpha", message.id)).toEqual({
          ...message, intent, projectId: null, itemId: null, scopeState: "team",
        });
      }
      const db = await reopen();
      for (const [result, intent] of [[first, "direct"], [plan, "planning"]] as const) {
        expect(await readArchitectMessage(db, "alpha", result.message.id)).toEqual({
          ...result.message, intent, ...ticket, scopeState: "valid",
        });
      }
      expect(await readArchitectMessage(db, "beta", first.message.id)).toBeNull();
      expect(await listRoleMessages(db, "alpha", "architect")).toHaveLength(7);
      expect(await architectActivity(db, "alpha")).toEqual({ revision: 0, idleRevision: 0, idle: true });
      expect(await db.q.select().from(db.t.architectEvent)).toEqual([]);
      expect(await automationRestriction(db, "alpha", "architect", ticket, new Date(start))).toBe("hold");
    }), spawnBudget(3));

  test("invalid recipients, intent, keys and scopes write neither mail nor activity",
    () => fixture(async (db) => {
      await seedProjects(db);
      for (const patch of [
        { role: "sentinel" }, { intent: undefined }, { intent: null, ...ticket }, { intent: "unknown" },
        { clientKey: undefined }, { clientKey: "" }, { clientKey: " " }, { itemId: "42" }, { projectId: null },
        { projectId: "foreign" }, { projectId: "*" }, { projectId: "missing" }, { ...ticket, itemId: "44" },
        { ...ticket, itemId: "missing" }, { ...ticket, itemId: "" },
      ]) {
        const invalid = { ...mail, ...patch } as typeof mail;
        await expect(deferArchitectMessage(db, invalid)).rejects.toThrow();
        await expect(recordArchitectMessage(db, "queue", "one", invalid)).rejects.toThrow();
      }
      for (const intent of ["planning", "routine"]) {
        await expect(recordArchitectMessage(db, "queue", "one", { ...mail, intent } as typeof mail)).rejects.toThrow("Invalid work intent");
      }
      for (const table of [db.t.architectActivity, db.t.architectEvent, db.t.roleMessage]) {
        expect(await db.q.select().from(table)).toEqual([]);
      }
    }), spawnBudget(3));

  test("transfers, deletion and malformed stored scopes stay stale without widening or losing unread mail",
    () => fixture(async (db, reader) => {
      const { q, t } = db;
      await seedProjects(db);
      const item = await deferArchitectMessage(db, { ...mail, ...ticket });
      const project = await deferArchitectMessage(db, { ...mail, ...whole, clientKey: "project" });
      const read = (id: number) => readArchitectMessage(reader, "alpha", id);
      expect(await read(project.message.id)).toMatchObject({ scopeState: "valid", ...whole, itemId: null });
      await q.update(t.item).set({ project_id: "third" }).where(eq(t.item.id, "42"));
      await q.update(t.project).set({ team_name: "beta" }).where(eq(t.project.id, "second"));
      async function checkStale() {
        expect(await read(item.message.id)).toEqual({ ...item.message, intent: "direct", ...ticket, scopeState: "stale" });
        expect(await read(project.message.id)).toEqual({ ...project.message, intent: "direct", ...whole, itemId: null, scopeState: "stale" });
        expect(await listRoleMessages(reader, "alpha", "architect")).toEqual([item.message, project.message]);
      }
      await checkStale();
      await q.delete(t.item).where(eq(t.item.id, "42"));
      await q.delete(t.item).where(eq(t.item.project_id, "second"));
      await q.delete(t.project).where(eq(t.project.id, "second"));
      await checkStale();
      for (const patch of [
        { project_id: null }, { project_id: "*" }, { architect_intent: null }, { architect_intent: "invalid", project_id: null, item_id: null },
      ]) {
        await q.update(t.roleMessage).set({ architect_intent: "direct", project_id: "first", item_id: "43", ...patch })
          .where(eq(t.roleMessage.id, item.message.id));
        expect((await read(item.message.id))?.scopeState).toBe("stale");
      }
      await q.delete(t.team).where(eq(t.team.name, "alpha"));
      expect(await q.select().from(t.roleMessage)).toEqual([]);
    }), spawnBudget(3));

  test("accepted mail, event and revision commit together, survive retries and roll back on failure",
    () => fixture(async (a, b, reopen) => {
      await seedProjects(a);
      const input = { ...mail, ...ticket, intent: "work" } as const;
      const work = (db: Store) => recordArchitectMessage(db, "queue", "one", input);
      const abort: Store = { ...a, txn: (what, body) => a.txn(what, async tx => {
        await body(tx);
        expect(await listRoleMessages(tx, "alpha", "architect")).toHaveLength(1);
        throw new Error("injected failure");
      }) };
      await expect(work(abort)).rejects.toThrow("injected failure");
      expect(await architectActivity(b, "alpha")).toEqual(empty);
      expect(await b.q.select().from(b.t.architectEvent)).toEqual([]);
      expect(await listRoleMessages(b, "alpha", "architect")).toEqual([]);
      expect(await reportArchitectIdle(b, "alpha", 0)).toBe("accepted");
      expect(await Promise.all([work(a), work(b)])).toEqual(expect.arrayContaining([false, true]));
      const db = await reopen();
      expect(await work(db)).toBe(false);
      expect(await recordArchitectMessage(db, "queue", "one", { ...mail, clientKey: "unused" })).toBe(false);
      await expect(recordArchitectMessage(db, "queue", "two", input)).rejects.toThrow("Message key conflict");
      expect(await reportArchitectIdle(db, "alpha", 0)).toBe("conflict");
      expect(await architectActivity(db, "alpha")).toEqual({ revision: 1, idleRevision: 0, idle: false });
      expect(await db.q.select().from(db.t.architectEvent)).toEqual([{ team: "alpha", source: "queue", transition: "one" }]);
      const unread = await listRoleMessages(db, "alpha", "architect");
      expect(unread).toHaveLength(1);
      expect(await readArchitectMessage(db, "alpha", unread[0]!.id)).toMatchObject({ ...ticket, intent: "work", scopeState: "valid" });
      expect(await recordArchitectMessage(db, "queue", "two", { ...mail, clientKey: "unused" })).toBe(true);
    }), spawnBudget(3));

  test("two transitions racing for a key commit only the winning event and message",
    () => fixture(async (a, b) => {
      const legacy = await sendRoleMessage(a, { ...mail, clientKey: "legacy" });
      expect(await readArchitectMessage(b, "alpha", legacy.message.id)).toEqual({
        ...legacy.message, intent: null, projectId: null, itemId: null, scopeState: "legacy",
      });
      await expect(deferArchitectMessage(a, { ...mail, clientKey: "legacy" })).rejects.toThrow("Message key conflict");
      await expect(recordArchitectMessage(a, "queue", "a", { ...mail, clientKey: "legacy" })).rejects.toThrow("Message key conflict");
      const race = (db: Store, key: string) => recordArchitectMessage(db, "queue", key, { ...mail, body: key });
      const results = await Promise.allSettled([race(a, "a"), race(b, "b")]);
      expect(results.filter(r => r.status === "fulfilled")).toEqual([{ status: "fulfilled", value: true }]);
      expect(results.find(r => r.status === "rejected")?.reason.message).toBe("Message key conflict");
      const winner = results[0].status === "fulfilled" ? "a" : "b";
      expect(await a.q.select().from(a.t.architectEvent)).toEqual([{ team: "alpha", source: "queue", transition: winner }]);
      expect(await architectActivity(b, "alpha")).toEqual({ revision: 1, idleRevision: null, idle: false });
      expect((await listRoleMessages(b, "alpha", "architect")).map(m => m.body)).toEqual([mail.body, winner]);
    }), spawnBudget(3));

  test("hold boundaries, exact scope, transfers, atomic replacement and independent restart lock",
    () => fixture(async ({ q, t }, reader, reopen) => {
      await seedProjects({ q, t });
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
