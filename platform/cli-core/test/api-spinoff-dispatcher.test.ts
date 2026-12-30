// A spinoff queued over the API records who dispatched it and the T3 thread it was dispatched from. The user
// comes from the scoped token alone, never the body; the admin token records none. A row a user dispatched has its
// readying note sent to that user's thread, never to the team's inbox or sentinel.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { addTeam, moveProject } from "../../../apps/cli/src/team.ts";
import { ApiClient, type ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { ROLE_CLIENT_LEVEL } from "../../../apps/cli/src/api/contract.ts";
import { apiHandoffTarget } from "../../../apps/cli/src/api/spinoff-client.ts";
import { T3Error, type T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { announceReadyNote, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { __setSh, listSpinoffs, type SpinoffRow } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi, type Call } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
/** A scoped user whose token is bound to `threads`: without a binding, a scoped dispatch may name only its own builder threads. */
function boundUser(user: string, threads: string[]) {
  const u = scopedUser(user);
  return { bearer: u.bearer, entry: { ...u.entry, threads } };
}
// alice's list also names threads the store records for others: a binding outranks another user's claim, but not
// the owner's or a role run's.
const alice = boundUser("alice", ["thread-a", "thread-o", "thread-role", "thread-builder", "thread-architect", "thread-moved", "thread-bobs"]);
const bob = boundUser("bob", ["thread-b"]);
const carol = scopedUser("carol");

async function ticket(store: Store, title: string): Promise<string> {
  const id = await createItem(store, { type: "task", title, projectId: "alpha" });
  return (await getItem(store, id))?.ref ?? id;
}

async function queue(call: Call, token: string, ref: string, extra: Record<string, unknown> = {}) {
  const res = await call("/spinoffs", {
    token,
    method: "POST",
    body: { ticket_ref: ref, repo: "alpha", branch: `b-${ref.toLowerCase()}`, mode: "agent", brief: "b", no_check: "test", ...extra },
  });
  expect([200, 201], res.text).toContain(res.status);
  return res.body as { row: SpinoffRow; deduped: boolean };
}

async function rowOf(store: Store, id: number): Promise<SpinoffRow> {
  return (await listSpinoffs(store)).find((r) => r.id === id)!;
}

/** A seam whose send fails the first `failures` times; every send is recorded. */
function seamOf(failures = 0): { seam: T3Seam; sends: T3SendInput[] } {
  let left = failures;
  const sends: T3SendInput[] = [];
  const seam = new Proxy({} as T3Seam, {
    get: (_t, key) =>
      key === "send"
        ? async (input: T3SendInput) => {
            sends.push(input);
            if (left-- > 0) throw new T3Error("unreachable", "T3 server not reachable");
          }
        : async () => {
            throw new Error(`${String(key)} is not used by the note`);
          },
  });
  return { seam, sends };
}

describe("POST /spinoffs records the dispatcher", () => {
  test(
    "a scoped token records its user and the thread the body names; a body's dispatched_by is ignored",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        const ref = await ticket(store, "alice work");
        const { row } = await queue(call, alice.bearer, ref, { dispatched_by: "mallory", dispatcher_thread_id: "thread-a" });
        const stored = await rowOf(store, row.id);
        expect(stored.dispatched_by).toBe("alice");
        expect(stored.dispatcher_thread_id).toBe("thread-a");
      });
    },
    BUDGET,
  );

  test(
    "the admin token records no dispatcher, even when the body names one",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        const ref = await ticket(store, "owner work");
        const { row } = await queue(call, ADMIN_TOKEN, ref, { dispatched_by: "mallory", dispatcher_thread_id: "thread-o" });
        const stored = await rowOf(store, row.id);
        expect(stored.dispatched_by).toBeNull();
        expect(stored.dispatcher_thread_id).toBe("thread-o");
      });
    },
    BUDGET,
  );

  test(
    "an empty or blank dispatcher_thread_id is stored as null",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        for (const blank of ["", "   "]) {
          const ref = await ticket(store, `blank ${JSON.stringify(blank)}`);
          const { row } = await queue(call, alice.bearer, ref, { dispatcher_thread_id: blank });
          const stored = await rowOf(store, row.id);
          expect(stored.dispatched_by).toBe("alice");
          expect(stored.dispatcher_thread_id).toBeNull();
        }
      });
    },
    BUDGET,
  );

  test(
    "a second user's dispatch onto a live row keeps the first dispatcher; a new row after a failed one takes the new one",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        const ref = await ticket(store, "shared work");
        const first = await queue(call, alice.bearer, ref, { dispatcher_thread_id: "thread-a" });
        const again = await queue(call, bob.bearer, ref, { dispatcher_thread_id: "thread-b" });
        expect(again.deduped).toBe(true);
        expect(again.row.id).toBe(first.row.id);
        const kept = await rowOf(store, first.row.id);
        expect([kept.dispatched_by, kept.dispatcher_thread_id]).toEqual(["alice", "thread-a"]);

        await store.q.update(store.t.spinoff).set({ status: "failed" }).where(eq(store.t.spinoff.id, first.row.id));
        const fresh = await queue(call, bob.bearer, ref, { dispatcher_thread_id: "thread-b" });
        expect(fresh.deduped).toBe(false);
        expect(fresh.row.id).not.toBe(first.row.id);
        const next = await rowOf(store, fresh.row.id);
        expect([next.dispatched_by, next.dispatcher_thread_id]).toEqual(["bob", "thread-b"]);
        const old = await rowOf(store, first.row.id);
        expect([old.dispatched_by, old.dispatcher_thread_id]).toEqual(["alice", "thread-a"]);
      });
    },
    BUDGET,
  );
});

describe("POST /spinoffs refuses a dispatcher thread that is not the caller's", () => {
  async function refused(call: Call, token: string, ref: string, thread: string) {
    const res = await call("/spinoffs", {
      token,
      method: "POST",
      body: { ticket_ref: ref, repo: "alpha", branch: `b-${ref.toLowerCase()}`, mode: "agent", brief: "b", no_check: "test", dispatcher_thread_id: thread },
    });
    expect(res.status, res.text).toBe(403);
    return res.text;
  }

  test(
    "a scoped user naming another user's recorded thread gets 403 and nothing is queued",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        await queue(call, alice.bearer, await ticket(store, "alice work"), { dispatcher_thread_id: "thread-a" });
        const before = (await listSpinoffs(store)).length;
        const ref = await ticket(store, "bob hijack");
        expect(await refused(call, bob.bearer, ref, "thread-a")).toContain("not one of the threads bound to 'bob'");
        expect(await refused(call, bob.bearer, ref, "  thread-a  ")).toContain("not one of the threads bound to 'bob'");
        expect((await listSpinoffs(store)).length).toBe(before);
      });
    },
    BUDGET,
  );

  test(
    "a scoped user naming a thread the owner dispatched from gets 403",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await queue(call, ADMIN_TOKEN, await ticket(store, "owner work"), { dispatcher_thread_id: "thread-o" });
        expect(await refused(call, alice.bearer, await ticket(store, "alice hijack"), "thread-o")).toContain("the owner's thread");
      });
    },
    BUDGET,
  );

  test(
    "a scoped user naming a team role thread gets 403",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await addTeam(store, { name: "alpha-team" });
        await moveProject(store, "alpha", "alpha-team");
        const now = new Date().toISOString();
        await store.q.insert(store.t.roleRun).values({ team: "alpha-team", role: "architect", thread_id: "thread-role", t3_host: "http://t3.local", started_at: now, last_activity_at: now });
        expect(await refused(call, alice.bearer, await ticket(store, "alice into role"), "thread-role")).toContain("team role thread");
      });
    },
    BUDGET,
  );

  test(
    "a scoped user naming the owner's builder thread gets 403, bound or not",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        const owner = await queue(call, ADMIN_TOKEN, await ticket(store, "owner build"));
        await store.q.update(store.t.spinoff).set({ t3_thread_id: "thread-builder" }).where(eq(store.t.spinoff.id, owner.row.id));
        expect(await refused(call, alice.bearer, await ticket(store, "alice into builder"), "thread-builder")).toContain("the owner's builder thread");
      });
    },
    BUDGET,
  );

  test(
    "a bound thread outranks another user's builder thread and a T3 agent row",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        const bobs = await queue(call, bob.bearer, await ticket(store, "bob build"));
        await store.q.update(store.t.spinoff).set({ t3_thread_id: "thread-bobs" }).where(eq(store.t.spinoff.id, bobs.row.id));
        const now = new Date().toISOString();
        await store.q.insert(store.t.agent).values({ id: "architect-alpha-team", status: "planning", started_at: now, heartbeat_at: now, ttl_s: 600, launcher: "t3", session_id: "thread-architect" });
        for (const thread of ["thread-bobs", "thread-architect"]) {
          const { row } = await queue(call, alice.bearer, await ticket(store, `alice from ${thread}`), { dispatcher_thread_id: thread, parallel: "test" });
          expect(row.dispatcher_thread_id).toBe(thread);
        }
      });
    },
    BUDGET,
  );

  test(
    "a thread recorded on the owner's archived spinoff gets 403; another user's archived one yields to a binding",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        // An archive table has its live table's columns, which its built type does not carry (schema.ts archiveOf).
        const archived = (r: Record<string, unknown>) => r as unknown as { archived_at: string };
        const at = new Date().toISOString();
        await store.q.insert(store.t.archiveSpinoff).values(archived({ dispatcher_thread_id: "thread-moved", archived_at: at }));
        expect(await refused(call, alice.bearer, await ticket(store, "alice into moved"), "thread-moved")).toContain("the owner's thread");
        await store.q.insert(store.t.archiveSpinoff).values(archived({ dispatched_by: "carol", dispatcher_thread_id: "thread-b", archived_at: at }));
        const { row } = await queue(call, bob.bearer, await ticket(store, "bob from b"), { dispatcher_thread_id: "thread-b" });
        expect(row.dispatcher_thread_id).toBe("thread-b");
      });
    },
    BUDGET,
  );

  test(
    "a token bound to threads refuses any other thread, one the store has never seen included, and takes its own",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call }) => {
        const before = (await listSpinoffs(store)).length;
        expect(await refused(call, alice.bearer, await ticket(store, "alice into unseen"), "thread-unseen")).toContain("not one of the threads bound to 'alice'");
        expect((await listSpinoffs(store)).length).toBe(before);
        const { row } = await queue(call, alice.bearer, await ticket(store, "alice own"), { dispatcher_thread_id: "thread-a" });
        expect((await rowOf(store, row.id)).dispatcher_thread_id).toBe("thread-a");
      });
    },
    BUDGET,
  );

  test(
    "a token with no thread list may name no thread but its own builder's, and may always dispatch without one",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const before = (await listSpinoffs(store)).length;
        const why = await refused(call, carol.bearer, await ticket(store, "carol unseen"), "thread-unseen");
        expect(why).toContain("not bound to 'carol'");
        expect(why).toContain("--thread");
        expect((await listSpinoffs(store)).length).toBe(before);
        const { row } = await queue(call, carol.bearer, await ticket(store, "carol threadless"));
        expect((await rowOf(store, row.id)).dispatcher_thread_id).toBeNull();
      });
    },
    BUDGET,
  );

  test(
    "a thread bound to two tokens is refused to both",
    async () => {
      const twice = boundUser("bob", ["thread-b", "thread-a"]);
      await withScopedApi([alice.entry, twice.entry], async ({ store, call }) => {
        expect(await refused(call, twice.bearer, await ticket(store, "bob into a"), "thread-a")).toContain("bound to another user's token");
        expect(await refused(call, alice.bearer, await ticket(store, "alice into a"), "thread-a")).toContain("bound to another user's token");
      });
    },
    BUDGET,
  );

  async function claim(call: Call, token: string, id: number) {
    const res = await call("/spinoffs/claim", { token, method: "POST", body: { id, holder: "launcher" } });
    expect(res.status, res.text).toBe(200);
  }

  async function stamp(call: Call, token: string, id: number, extra: Record<string, unknown>) {
    return call("/spinoffs/stamp", { token, method: "POST", body: { id, outcome: "launched", launcher: "t3", ...extra } });
  }

  test(
    "a scoped user may dispatch from their own T3 builder thread, whose stamp registered an agent row",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const own = await queue(call, carol.bearer, await ticket(store, "carol build"));
        await claim(call, carol.bearer, own.row.id);
        const stamped = await stamp(call, carol.bearer, own.row.id, { t3_thread_id: "thread-carol-builder", session_id: "thread-carol-builder" });
        expect(stamped.status, stamped.text).toBe(200);
        const agents = await store.q.select({ id: store.t.agent.id }).from(store.t.agent).where(eq(store.t.agent.session_id, "thread-carol-builder"));
        expect(agents.length).toBe(1);
        const child = await queue(call, carol.bearer, await ticket(store, "carol from her builder"), { dispatcher_thread_id: "thread-carol-builder", parallel: "test" });
        expect(child.row.dispatcher_thread_id).toBe("thread-carol-builder");
      });
    },
    BUDGET,
  );

  test(
    "a scoped stamp cannot record another user's thread as its builder thread, and the owner still dispatches from it",
    async () => {
      await withScopedApi([carol.entry, bob.entry], async ({ store, call }) => {
        const own = await queue(call, carol.bearer, await ticket(store, "carol build"));
        await claim(call, carol.bearer, own.row.id);
        for (const extra of [{ t3_thread_id: "thread-b" }, { session_id: "thread-b" }]) {
          const res = await stamp(call, carol.bearer, own.row.id, extra);
          expect(res.status, res.text).toBe(403);
          expect(res.text).toContain("bound to another user's token");
        }
        expect((await rowOf(store, own.row.id)).t3_thread_id).toBeNull();
        const bobs = await queue(call, bob.bearer, await ticket(store, "bob work"), { dispatcher_thread_id: "thread-b", parallel: "test" });
        expect(bobs.row.dispatcher_thread_id).toBe("thread-b");
        const res = await stamp(call, carol.bearer, own.row.id, { t3_thread_id: "thread-b" });
        expect(res.status, res.text).toBe(403);
      });
    },
    BUDGET,
  );

  test(
    "a scoped token stamps only its own rows, not another user's or the owner's",
    async () => {
      await withScopedApi([carol.entry, bob.entry], async ({ store, call }) => {
        const bobs = await queue(call, bob.bearer, await ticket(store, "bob build"));
        await claim(call, bob.bearer, bobs.row.id);
        const owners = await queue(call, ADMIN_TOKEN, await ticket(store, "owner build"), { parallel: "test" });
        await claim(call, ADMIN_TOKEN, owners.row.id);
        for (const id of [bobs.row.id, owners.row.id]) {
          for (const extra of [{ t3_thread_id: "thread-carol-new" }, {}]) {
            const res = await stamp(call, carol.bearer, id, extra);
            expect(res.status, res.text).toBe(403);
            expect(res.text).toContain("was not dispatched by 'carol'");
          }
          expect((await rowOf(store, id)).t3_thread_id).toBeNull();
        }
      });
    },
    BUDGET,
  );

  test(
    "a scoped token neither lists nor claims a row it did not dispatch",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const owners = await queue(call, ADMIN_TOKEN, await ticket(store, "owner build"));
        const mine = await queue(call, carol.bearer, await ticket(store, "carol build"), { parallel: "test" });
        const list = await call("/spinoffs/launchable", { token: carol.bearer, method: "POST", body: { holder: "drain" } });
        expect(list.status, list.text).toBe(200);
        const ids = (list.body as { rows: { row: { id: number } }[] }).rows.map((r) => r.row.id);
        expect(ids).toContain(mine.row.id);
        expect(ids).not.toContain(owners.row.id);
        const res = await call("/spinoffs/claim", { token: carol.bearer, method: "POST", body: { id: owners.row.id, holder: "drain" } });
        expect(res.status, res.text).toBe(403);
        expect(res.text).toContain("claims only its own rows");
        expect((await rowOf(store, owners.row.id)).status).toBe("pending");
      });
    },
    BUDGET,
  );

  test(
    "a relaunch of the user's own ticket may adopt the thread its earlier row left open",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const ref = await ticket(store, "carol relaunch");
        const first = await queue(call, carol.bearer, ref);
        await claim(call, carol.bearer, first.row.id);
        const ok = await stamp(call, carol.bearer, first.row.id, { t3_thread_id: "thread-x", session_id: "thread-x" });
        expect(ok.status, ok.text).toBe(200);
        await store.q.update(store.t.spinoff).set({ status: "failed" }).where(eq(store.t.spinoff.id, first.row.id));
        const second = await queue(call, carol.bearer, ref, { parallel: "test" });
        expect(second.row.id).not.toBe(first.row.id);
        await claim(call, carol.bearer, second.row.id);
        const again = await stamp(call, carol.bearer, second.row.id, { t3_thread_id: "thread-x", session_id: "thread-x" });
        expect(again.status, again.text).toBe(200);
      });
    },
    BUDGET,
  );

  test(
    "a row whose builder id names an existing agent does not earn that agent's thread",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        // On an ob repo the builder id is the branch the caller sends; here an agent row takes the row's id instead.
        const ref = await ticket(store, "carol as architect");
        const now = new Date().toISOString();
        await store.q.insert(store.t.agent).values({ id: ref.toLowerCase(), status: "planning", started_at: now, heartbeat_at: now, ttl_s: 600, launcher: "t3", session_id: "thread-architect" });
        const { row } = await queue(call, carol.bearer, ref);
        await claim(call, carol.bearer, row.id);
        const res = await stamp(call, carol.bearer, row.id, { t3_thread_id: "thread-architect", session_id: "thread-architect" });
        expect(res.status, res.text).toBe(403);
        expect(res.text).toContain("cannot move or finish it");
        expect(await refused(call, carol.bearer, await ticket(store, "carol from architect"), "thread-architect")).toContain("not bound to 'carol'");
      });
    },
    BUDGET,
  );

  test(
    "a scoped write cannot move an agent off its thread to free it",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const ref = await ticket(store, "decoy");
        const now = new Date().toISOString();
        // The agent row names the ticket, so the agents route finds it in carol's scope.
        await store.q.insert(store.t.agent).values({ id: ref.toLowerCase(), ticket: ref, status: "planning", started_at: now, heartbeat_at: now, ttl_s: 600, launcher: "t3", session_id: "thread-architect" });
        const { row } = await queue(call, carol.bearer, ref);
        await claim(call, carol.bearer, row.id);
        const res = await stamp(call, carol.bearer, row.id, { t3_thread_id: "thread-decoy", session_id: "thread-decoy" });
        expect(res.status, res.text).toBe(403);
        expect(res.text).toContain("cannot move or finish it");
        const moved = await call("/agents", {
          token: carol.bearer,
          method: "POST",
          body: { action: "register", id: ref.toLowerCase(), ticket: ref, launcher: "t3", session_id: "thread-decoy", no_lease: true },
        });
        expect(moved.status, moved.text).toBe(403);
        for (const body of [{ action: "register", launcher: "claude" }, { action: "done" }]) {
          const res2 = await call("/agents", { token: carol.bearer, method: "POST", body: { id: ref.toLowerCase(), ticket: ref, no_lease: true, ...body } });
          expect(res2.status, res2.text).toBe(403);
        }
        const relabel = await stamp(call, carol.bearer, row.id, { launcher: "claude" });
        expect(relabel.status, relabel.text).toBe(403);
        const [agent] = await store.q.select({ session: store.t.agent.session_id }).from(store.t.agent).where(eq(store.t.agent.id, ref.toLowerCase()));
        expect(agent?.session).toBe("thread-architect");
        expect(await refused(call, carol.bearer, await ticket(store, "carol from architect"), "thread-architect")).toContain("not bound to 'carol'");
      });
    },
    BUDGET,
  );

  test(
    "landing a row leaves an agent that took its builder id in another thread",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const ref = await ticket(store, "late agent");
        const { row } = await queue(call, carol.bearer, ref);
        await claim(call, carol.bearer, row.id);
        expect((await stamp(call, carol.bearer, row.id, { launcher: "claude" })).status).toBe(200);
        const now = new Date().toISOString();
        await store.q
          .insert(store.t.agent)
          .values({ id: ref.toLowerCase(), ticket: ref, status: "planning", started_at: now, heartbeat_at: now, ttl_s: 600, launcher: "t3", session_id: "thread-architect" })
          .onConflictDoUpdate({ target: store.t.agent.id, set: { launcher: "t3", session_id: "thread-architect" } });
        const land = await call("/spinoffs/land", { token: carol.bearer, method: "POST", body: { id: row.id } });
        expect(land.status, land.text).toBe(200);
        const [agent] = await store.q.select({ session: store.t.agent.session_id }).from(store.t.agent).where(eq(store.t.agent.id, ref.toLowerCase()));
        expect(agent?.session).toBe("thread-architect");
        expect(await refused(call, carol.bearer, await ticket(store, "carol from architect"), "thread-architect")).toContain("not bound to 'carol'");
      });
    },
    BUDGET,
  );

  test(
    "a scoped register that writes an agent's own session back is not refused",
    async () => {
      await withScopedApi([carol.entry, bob.entry], async ({ store, call }) => {
        await queue(call, bob.bearer, await ticket(store, "bob work"), { dispatcher_thread_id: "thread-b" });
        const ref = await ticket(store, "shared agent");
        const now = new Date().toISOString();
        await store.q.insert(store.t.agent).values({ id: "team-agent", ticket: ref, status: "planning", started_at: now, heartbeat_at: now, ttl_s: 600, launcher: "t3", session_id: "thread-b" });
        const res = await call("/agents", {
          token: carol.bearer,
          method: "POST",
          body: { action: "register", id: "team-agent", ticket: ref, launcher: "t3", session_id: "thread-b", status: "working", no_lease: true },
        });
        expect(res.status, res.text).toBe(200);
      });
    },
    BUDGET,
  );

  test(
    "a scoped stamp checks session_id even when the body names no launcher",
    async () => {
      await withScopedApi([carol.entry, bob.entry], async ({ store, call }) => {
        const own = await queue(call, carol.bearer, await ticket(store, "carol build"));
        await claim(call, carol.bearer, own.row.id);
        const res = await call("/spinoffs/stamp", {
          token: carol.bearer,
          method: "POST",
          body: { id: own.row.id, outcome: "launched", t3_thread_id: "thread-carol-x", session_id: "thread-b" },
        });
        expect(res.status, res.text).toBe(403);
        expect(res.text).toContain("session_id thread-b");
        const agents = await store.q.select({ id: store.t.agent.id }).from(store.t.agent).where(eq(store.t.agent.session_id, "thread-b"));
        expect(agents.length).toBe(0);
        const bobs = await queue(call, bob.bearer, await ticket(store, "bob work"), { dispatcher_thread_id: "thread-b", parallel: "test" });
        expect(bobs.row.dispatcher_thread_id).toBe("thread-b");
      });
    },
    BUDGET,
  );

  test(
    "a scoped failed stamp records no builder thread, so it cannot claim an unseen one",
    async () => {
      await withScopedApi([carol.entry], async ({ store, call }) => {
        const own = await queue(call, carol.bearer, await ticket(store, "carol build"));
        await claim(call, carol.bearer, own.row.id);
        const res = await call("/spinoffs/stamp", {
          token: carol.bearer,
          method: "POST",
          body: { id: own.row.id, outcome: "failed", error: "boom", launcher: "t3", t3_thread_id: "thread-owner-unseen" },
        });
        expect(res.status, res.text).toBe(200);
        expect((await rowOf(store, own.row.id)).t3_thread_id).toBeNull();
        expect(await refused(call, carol.bearer, await ticket(store, "carol from unseen"), "thread-owner-unseen")).toContain("not bound to 'carol'");
        // A row that never launched is not a builder thread even when its thread got there another way.
        await store.q.update(store.t.spinoff).set({ t3_thread_id: "thread-owner-unseen" }).where(eq(store.t.spinoff.id, own.row.id));
        expect(await refused(call, carol.bearer, await ticket(store, "carol from unseen 2"), "thread-owner-unseen")).toContain("not bound to 'carol'");
      });
    },
    BUDGET,
  );

  test(
    "a scoped agent cannot register with another user's thread as its session, and may re-register its own",
    async () => {
      await withScopedApi([carol.entry, bob.entry], async ({ store, call }) => {
        const ref = await ticket(store, "carol agent");
        const register = (session_id: string) =>
          call("/agents", { token: carol.bearer, method: "POST", body: { action: "register", id: "carol-agent", ticket: ref, launcher: "t3", session_id, no_lease: true } });
        const res = await register("thread-b");
        expect(res.status, res.text).toBe(403);
        expect(res.text).toContain("session_id thread-b");
        const bobs = await queue(call, bob.bearer, await ticket(store, "bob work"), { dispatcher_thread_id: "thread-b" });
        expect(bobs.row.dispatcher_thread_id).toBe("thread-b");
        for (let i = 0; i < 2; i++) {
          const own = await register("thread-carol-chat");
          expect(own.status, own.text).toBe(200);
        }
      });
    },
    BUDGET,
  );

  test(
    "a scoped user may name their own recorded thread again, and the admin token is not checked",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await queue(call, alice.bearer, await ticket(store, "alice one"), { dispatcher_thread_id: "thread-a" });
        const { row } = await queue(call, alice.bearer, await ticket(store, "alice two"), { dispatcher_thread_id: "thread-a" });
        expect((await rowOf(store, row.id)).dispatcher_thread_id).toBe("thread-a");
        const owner = await queue(call, ADMIN_TOKEN, await ticket(store, "owner reuse"), { dispatcher_thread_id: "thread-a" });
        expect((await rowOf(store, owner.row.id)).dispatcher_thread_id).toBe("thread-a");
      });
    },
    BUDGET,
  );
});

describe("the readying note of a row queued over the API", () => {
  /** Alice's and bob's rows and an owner row, all on alpha, whose team has a sentinel. */
  async function rows(store: Store, call: Call) {
    await addTeam(store, { name: "alpha-team" });
    await moveProject(store, "alpha", "alpha-team");
    const a = await queue(call, alice.bearer, await ticket(store, "alice work"), { dispatcher_thread_id: "thread-a" });
    await queue(call, bob.bearer, await ticket(store, "bob work"), { dispatcher_thread_id: "thread-b" });
    const noThread = await queue(call, alice.bearer, await ticket(store, "alice, no thread"));
    const owner = await queue(call, ADMIN_TOKEN, await ticket(store, "owner work"));
    return { alice: await rowOf(store, a.row.id), noThread: await rowOf(store, noThread.row.id), owner: await rowOf(store, owner.row.id) };
  }

  /** The handoff's client: the real API client talking to the in-process server with the admin token. */
  function client(api: (req: Request) => Promise<Response>): ApiClient {
    const transport: ApiTransport = async (req) => {
      const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
      return { status: res.status, body: await res.text() };
    };
    return new ApiClient({ base: "http://api-host.local", token: ADMIN_TOKEN, transport, retry: { totalMs: 0 } });
  }

  /** Every team path recorded, so a test can show none was taken. */
  function teamPaths() {
    const touched: string[] = [];
    return {
      touched,
      inbox: async () => void touched.push("inbox"),
      deliver: async () => {
        touched.push("deliver");
        return { kind: "idle" } as never;
      },
    };
  }

  async function announce(row: SpinoffRow, route: Awaited<ReturnType<typeof apiHandoffTarget>>, seam: T3Seam, paths: ReturnType<typeof teamPaths>) {
    return announceReadyNote({
      row: { id: row.id, ticket_ref: row.ticket_ref, branch: row.branch, worktree: row.worktree ?? "/w", status: "ready-for-gate" },
      route,
      launcher: "t3",
      state: "State: landable",
      builderNote: null,
      commitsAhead: 1,
      headSha: "abc1234",
      seam,
      sleep: async () => {},
      inbox: paths.inbox,
      deliver: paths.deliver,
    });
  }

  test(
    "goes to the dispatcher's own thread with other users' rows present, and never touches the team inbox",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call, api }) => {
        const r = await rows(store, call);
        const route = await apiHandoffTarget(client(api), r.alice);
        expect(route).toEqual({ kind: "thread", threadId: "thread-a", label: "alice's thread" });
        const fake = seamOf();
        const paths = teamPaths();
        const out = await announce(r.alice, route, fake.seam, paths);
        expect(out.outcome).toBe("sent");
        expect(fake.sends.map((s) => s.threadId)).toEqual(["thread-a"]);
        expect(paths.touched).toEqual([]);
      });
    },
    BUDGET,
  );

  test(
    "a send that fails twice is a failed note naming the dispatcher",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call, api }) => {
        const r = await rows(store, call);
        const route = await apiHandoffTarget(client(api), r.alice);
        const fake = seamOf(2);
        const paths = teamPaths();
        const out = await announce(r.alice, route, fake.seam, paths);
        expect(out.outcome).toBe("failed");
        expect(out.reason).toContain("thread-a");
        expect(fake.sends.map((s) => s.threadId)).toEqual(["thread-a", "thread-a"]);
        expect(paths.touched).toEqual([]);
      });
    },
    BUDGET,
  );

  test(
    "a user's row with no thread fails by name and sends nothing, not even to the sentinel",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call, api }) => {
        const r = await rows(store, call);
        const route = await apiHandoffTarget(client(api), r.noThread);
        expect(route).toEqual({ kind: "failed", reason: "no dispatcher thread" });
        const fake = seamOf();
        const paths = teamPaths();
        const out = await announce(r.noThread, route, fake.seam, paths);
        expect(out.outcome).toBe("failed");
        expect(out.reason).toBe("no dispatcher thread");
        expect(fake.sends).toEqual([]);
        expect(paths.touched).toEqual([]);
      });
    },
    BUDGET,
  );

  test(
    "an owner's row still goes to the team's sentinel, through its inbox and its run, never a bound thread",
    async () => {
      await withScopedApi([alice.entry, bob.entry], async ({ store, call, api }) => {
        const r = await rows(store, call);
        const route = await apiHandoffTarget(client(api), r.owner);
        expect(route.kind).toBe("team");
        const fake = seamOf();
        const paths = teamPaths();
        const out = await announce(r.owner, route, fake.seam, paths);
        expect(out.outcome).toBe("sent");
        expect(fake.sends).toEqual([]);
        expect(paths.touched).toEqual(["inbox", "deliver"]);
      });
    },
    BUDGET,
  );
});

describe("POST /teams/:name/runs/:id and a role run's thread", () => {
  test(
    "a scoped token cannot open a role run, so a start fails before a thread is launched; the admin token opens it",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await addTeam(store, { name: "alpha-team" });
        await moveProject(store, "alpha", "alpha-team");
        const body = { role: "architect", t3_host: "http://t3.local", role_client: ROLE_CLIENT_LEVEL };
        const scoped = await call("/teams/alpha-team/runs", { token: alice.bearer, method: "POST", body });
        expect(scoped.status, scoped.text).toBe(403);
        expect(await store.q.select({ id: store.t.roleRun.id }).from(store.t.roleRun)).toEqual([]);
        const admin = await call("/teams/alpha-team/runs", { token: ADMIN_TOKEN, method: "POST", body });
        expect(admin.status, admin.text).toBe(201);
      });
    },
    BUDGET,
  );

  test(
    "a scoped token cannot set a run's thread_id; it may still record activity, and the admin token may set the thread",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await addTeam(store, { name: "alpha-team" });
        await moveProject(store, "alpha", "alpha-team");
        const now = new Date().toISOString();
        const [run] = await store.q
          .insert(store.t.roleRun)
          .values({ team: "alpha-team", role: "architect", thread_id: "thread-role", t3_host: "http://t3.local", started_at: now, last_activity_at: now })
          .returning({ id: store.t.roleRun.id });
        const path = `/teams/alpha-team/runs/${run!.id}`;
        for (const thread_id of ["thread-b", null, ""]) {
          const res = await call(path, { token: alice.bearer, method: "POST", body: { thread_id, role_client: ROLE_CLIENT_LEVEL } });
          expect(res.status, res.text).toBe(403);
          expect(res.body.error.message).toContain("thread_id");
        }
        const threadOf = async () => (await store.q.select({ t: store.t.roleRun.thread_id }).from(store.t.roleRun).where(eq(store.t.roleRun.id, run!.id)))[0]!.t;
        expect(await threadOf()).toBe("thread-role");
        const activity = await call(path, { token: alice.bearer, method: "POST", body: { item_count: 3, role_client: ROLE_CLIENT_LEVEL } });
        expect(activity.status, activity.text).toBe(200);
        const admin = await call(path, { token: ADMIN_TOKEN, method: "POST", body: { thread_id: "thread-next", role_client: ROLE_CLIENT_LEVEL } });
        expect(admin.status, admin.text).toBe(200);
        expect(await threadOf()).toBe("thread-next");
      });
    },
    BUDGET,
  );
});

test.each(["null", "omitted"])("API dispatch groups after the server commits the stamp (group %s)", async loose => {
  const limited = scopedUser("limited");
  limited.entry.families = ["teams", "spinoffs"];
  await withScopedApi([carol.entry, limited.entry], async ({ store, call, api }) => {
    const root = mkdtempSync(join(tmpdir(), "team-"));
    const repo = join(root, "alpha");
    mkdirSync(join(repo, ".git"), { recursive: true });
    await setConfig(store, "repo_checkouts", JSON.stringify({ alpha: repo }));
    await addTeam(store, { name: "slash", display_name: "Slash" });
    await moveProject(store, "alpha", "slash");
    const ref = await ticket(store, "first");
    const { row } = await queue(call, carol.bearer, ref, { launcher: "t3" });
    mkdirSync(repo + "." + row.ticket_ref, { recursive: true });
    const requests: string[] = [];
    const transport: ApiTransport = async req => {
      requests.push(req.method);
      const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
      return { status: res.status, body: await res.text() };
    };
    const run = (args: string[], token = ADMIN_TOKEN) => runCli(freshDbPath(), args, { api: { base: "http://api-host.local", token, transport } });
    const restore = __setSh(cmd => ({ ok: true, err: "", out: cmd.includes("--abbrev-ref") ? "HEAD" : "" }));
    const fake = installFakeT3([repo]);
    const launch = fake.seam.launch;
    fake.seam.launch = async input => {
      const result = await launch(input);
      if (loose === "null") fake.threads[0]!.group = null;
      return result;
    };
    try {
      const result = await run(["spinoff", "drain", "--repo", "alpha"]);
      expect(result.code, result.err).toBe(0);
      const stored = await rowOf(store, row.id);
      expect(stored).toMatchObject({ status: "launched", dispatched_by: carol.entry.user, t3_thread_id: "t3-1" });
      expect(fake.launches).toHaveLength(1);
      expect(fake.groups, result.err + stored.worktree).toMatchObject([{ threadId: "t3-1", group: { name: "Slash" } }]);
      if (loose === "null") return;
      fake.threads[0]!.group = null;
      requests.length = 0;
      const preview = ["t3", "team", "show", "slash", "--preview-groups"];
      const visible = await run([...preview, "--json"], carol.bearer);
      expect(visible.code, visible.err).toBe(0);
      expect(JSON.parse(visible.out).group_preview.threads).toEqual([
        { source: "build #" + row.id, thread_id: "t3-1", eligible: true, reason: null },
      ]);
      delete fake.threads[0]!.group;
      expect(await run([...preview, "--json"], carol.bearer)).toEqual(visible);
      fake.seam.supportsGrouping = async () => false;
      expect((await run(preview)).out).toContain("t3-1  unknown");
      fake.seam.supportsGrouping = async () => true;
      const restricted = await run(preview, limited.bearer);
      expect(restricted.code, restricted.err).toBe(0);
      expect(restricted.out).toContain("t3-1  unknown membership");
      expect(restricted.out).not.toContain("beta");
      const apply = ["t3", "team", "group-open", "slash"];
      expect((await run(apply, limited.bearer)).out).toContain("skipped: unknown membership");
      const proof = fake.seam.launchByRequest;
      fake.seam.launchByRequest = async () => null;
      expect((await run(preview)).out).toContain("t3-1  unverified");
      expect([...new Set(requests)]).toEqual(["GET"]);
      expect(fake.groups).toHaveLength(1);
      expect(fake.threads[0]!.group).toBeUndefined();
      fake.seam.launchByRequest = proof!;
      expect((await run(apply, carol.bearer)).out).toContain("t3-1  placed");
      const repeat = await run([...apply, "--json"], carol.bearer);
      expect(JSON.parse(repeat.out).group_open.threads[0]).toMatchObject({ placed: false, reason: "already grouped" });
      expect(fake.groups).toHaveLength(2);
      expect([...new Set(requests)]).toEqual(["GET"]);
      expect(fake.launches).toHaveLength(1);
      expect(await rowOf(store, row.id)).toEqual(stored);
    } finally {
      fake.restore();
      restore();
      rmSync(root, { recursive: true, force: true });
    }
  });
}, BUDGET);
