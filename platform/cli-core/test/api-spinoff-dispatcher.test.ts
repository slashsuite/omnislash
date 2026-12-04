// A spinoff queued over the API records who dispatched it and the T3 thread it was dispatched from. The user
// comes from the scoped token alone, never the body; the admin token records none. A row a user dispatched has its
// readying note sent to that user's thread, never to the team's inbox or sentinel.
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import { addTeam } from "../../../apps/cli/src/team.ts";
import { ApiClient, type ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { apiHandoffTarget } from "../../../apps/cli/src/api/spinoff-client.ts";
import { T3Error, type T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { announceReadyNote, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { listSpinoffs, type SpinoffRow } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi, type Call } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const alice = scopedUser("alice");
const bob = scopedUser("bob");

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
        expect(await refused(call, bob.bearer, ref, "thread-a")).toContain("another user's thread");
        expect(await refused(call, bob.bearer, ref, "  thread-a  ")).toContain("another user's thread");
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
        expect(await refused(call, alice.bearer, await ticket(store, "alice hijack"), "thread-o")).toContain("another user's thread");
      });
    },
    BUDGET,
  );

  test(
    "a scoped user naming a team role thread gets 403",
    async () => {
      await withScopedApi([alice.entry], async ({ store, call }) => {
        await addTeam(store, { name: "alpha-team", projects: ["alpha"] });
        const now = new Date().toISOString();
        await store.q.insert(store.t.roleRun).values({ team: "alpha-team", role: "architect", thread_id: "thread-role", t3_host: "http://t3.local", started_at: now, last_activity_at: now });
        expect(await refused(call, alice.bearer, await ticket(store, "alice into role"), "thread-role")).toContain("team role thread");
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
    await addTeam(store, { name: "alpha-team", projects: ["alpha"] });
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
