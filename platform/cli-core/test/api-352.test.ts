











import { eq } from "drizzle-orm";
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { createObApi, isObApiPath } from "../../../apps/cli/src/api/server.ts";
import { loadApiToken, tokenMatches } from "../../../apps/cli/src/api/token.ts";
import { OB_API_LOCAL_ONLY, OB_API_PREFIX, describeRoutes, type ObApiErrorBody } from "../../../apps/cli/src/api/contract.ts";


const byCodeUnit = (x: string | null, y: string | null) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0);

const TOKEN = "a-test-bearer-token-that-is-long-enough";
const OTHER_TOKEN = "a-different-bearer-token-of-similar-size";
const BUDGET = spawnBudget(4);

function url(path: string): string {
  return `http://api-host.local${OB_API_PREFIX}${path}`;
}

interface Call {
  method?: string;
  body?: unknown;
  /** Omit for the good token; pass null for NO Authorization header at all. */
  token?: string | null;
}

interface ApiCtx {
  store: Store;
  /** The handler under test, called with a real Request rather than over a socket. */
  api: (req: Request) => Promise<Response>;
  call(path: string, opts?: Call): Promise<{ status: number; body: any }>;
  /** Create an item through the API and return its id -- the fixture the mutation tests start from. */
  makeItem(title: string, extra?: Record<string, unknown>): Promise<string>;
  raw(path: string, init: RequestInit): Promise<Response>;
  /** Take the token away (or put it back) to exercise the disabled path against a live store. */
  setToken(value: string | null, message?: string | null): void;
}

/**
 * One API over one real Postgres database, torn down afterwards.
 *
 * A database PER TEST rather than one for the file: the harness releases every lease after each test
 * (`installPgTestHooks`), so a database opened in `beforeAll` is dropped out from under the second test.
 * That is the harness working as designed -- isolation is a whole database -- and the cost is paid here
 * rather than worked around.
 */
async function withApi(fn: (ctx: ApiCtx) => Promise<void>): Promise<void> {
  const lease = await leaseRealPgDb();
  const store = await openStore({
    kind: "postgres",
    connection: lease.options as unknown as Record<string, unknown>,
  });
  let tokenValue: string | null = TOKEN;
  let tokenMessage: string | null = null;
  const api = createObApi({
    store: async () => store,
    token: () => ({ token: tokenValue, path: "/nowhere/.ob_api_token", reason: null, message: tokenMessage }),
  });
  const raw = async (path: string, init: RequestInit): Promise<Response> => api(new Request(url(path), init));
  const call = async (path: string, opts: Call = {}): Promise<{ status: number; body: any }> => {
    const headers: Record<string, string> = {};
    const token = opts.token === undefined ? TOKEN : opts.token;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const res = await raw(path, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers,
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text.length > 0 ? JSON.parse(text) : null };
  };
  const makeItem = async (title: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const created = await call("/items", { body: { type: "task", title, ...extra } });
    expect(created.status).toBe(201);
    expect(typeof created.body.id).toBe("string");
    return created.body.id as string;
  };
  try {
    await fn({
      store,
      api,
      call,
      makeItem,
      raw,
      setToken: (value, message = null) => {
        tokenValue = value;
        tokenMessage = message;
      },
    });
  } finally {
    await store.close();
    await lease.release();
  }
}

describe("the ob API refuses before it does anything (352, map D5)", () => {
  test(
    "a request with NO token and one with the WRONG token are indistinguishable, and neither echoes it",
    async () => {
      await withApi(async ({ call, raw }) => {
        const missing = await call("/next", { token: null });
        const wrong = await call("/next", { token: OTHER_TOKEN });
        expect(missing.status).toBe(401);
        expect(wrong.status).toBe(401);


        expect(missing.body).toEqual(wrong.body);
        expect((missing.body as ObApiErrorBody).error.code).toBe("unauthorized");

        const res = await raw("/next", { headers: { authorization: `Bearer ${OTHER_TOKEN}` } });
        const text = await res.text();
        expect(text).not.toContain(TOKEN);
        expect(text).not.toContain(OTHER_TOKEN);
        expect(res.headers.get("www-authenticate")).toBe('Bearer realm="ob"');
      });
    },
    BUDGET,
  );

  test(
    "a malformed Authorization header is a 401, not a crash and not a pass",
    async () => {
      await withApi(async ({ raw }) => {
        for (const header of ["", "Bearer", `Basic ${TOKEN}`, "Bearer ", `Token ${TOKEN}`]) {
          const res = await raw("/next", { headers: header ? { authorization: header } : {} });
          expect({ header, status: res.status }).toEqual({ header, status: 401 });
        }
      });
    },
    BUDGET,
  );

  test(
    "with no token configured the API is DISABLED (503), not open",
    async () => {
      await withApi(async ({ call, setToken }) => {
        setToken(null, "no API token file at /nowhere/.ob_api_token, so the ob API is disabled");

        const res = await call("/next");
        expect(res.status).toBe(503);
        expect((res.body as ObApiErrorBody).error.code).toBe("api_disabled");

        expect((res.body as ObApiErrorBody).error.message).toContain("/nowhere/.ob_api_token");
      });
    },
    BUDGET,
  );

  test(
    "an unknown endpoint, and a served path with the wrong METHOD, refuse by name and list what is served",
    async () => {
      await withApi(async ({ call }) => {


        const rpc = await call("/rpc/close", { body: { argv: ["close", "1"] } });
        expect(rpc.status).toBe(404);
        expect((rpc.body as ObApiErrorBody).error.code).toBe("unknown_endpoint");
        expect((rpc.body as ObApiErrorBody).error.served).toEqual(describeRoutes());

        const wrongMethod = await call("/next", { method: "DELETE" });
        expect(wrongMethod.status).toBe(404);
        expect((wrongMethod.body as ObApiErrorBody).error.code).toBe("unknown_endpoint");



        const malformed = await call("/leases/%");
        expect(malformed.status).toBe(400);
        expect((malformed.body as ObApiErrorBody).error.code).toBe("invalid_request");



        for (const [command, reason] of Object.entries(OB_API_LOCAL_ONLY)) {
          const res = await call(`/${command}`);
          expect({ command, status: res.status }).toEqual({ command, status: 404 });
          const message = (res.body as ObApiErrorBody).error.message;
          expect({ command, named: message.includes(command) }).toEqual({ command, named: true });
          expect({ command, reasoned: message.includes(reason) }).toEqual({ command, reasoned: true });
        }
      });
    },
    BUDGET,
  );

  test("isObApiPath claims the prefix and nothing else", () => {
    expect(isObApiPath("/api/ob")).toBe(true);
    expect(isObApiPath("/api/ob/next")).toBe(true);
    expect(isObApiPath("/api/obscure")).toBe(false);
    expect(isObApiPath("/api/journal")).toBe(false);
    expect(isObApiPath("/")).toBe(false);
  });
});

describe("the token file itself (352, map D5)", () => {
  test("a 600 file loads; a group-readable one is REFUSED and an absent one disables", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-api-token-"));
    try {
      const good = join(dir, "good");
      writeFileSync(good, `${TOKEN}\n`);
      chmodSync(good, 0o600);
      const loaded = loadApiToken(good);
      expect(loaded.token).toBe(TOKEN);
      expect(loaded.reason).toBeNull();

      const loose = join(dir, "loose");
      writeFileSync(loose, TOKEN);
      chmodSync(loose, 0o644);
      const refused = loadApiToken(loose);
      expect(refused.token).toBeNull();
      expect(refused.reason).toBe("permissions");

      expect(refused.message).toContain(loose);
      expect(refused.message).not.toContain(TOKEN);

      const empty = join(dir, "empty");
      writeFileSync(empty, "   \n");
      chmodSync(empty, 0o600);
      expect(loadApiToken(empty).reason).toBe("empty");

      const absent = loadApiToken(join(dir, "nothing-here"));
      expect(absent.token).toBeNull();
      expect(absent.reason).toBe("absent");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tokenMatches is false for every near miss, and never throws on a length difference", () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches(TOKEN.slice(0, -1), TOKEN)).toBe(false);
    expect(tokenMatches("", TOKEN)).toBe(false);
    expect(tokenMatches(null, TOKEN)).toBe(false);
    expect(tokenMatches(TOKEN, null)).toBe(false);
  });
});

describe("the working loop over the API (352)", () => {
  test(
    "create -> read back -> note -> tag -> state -> close -> reopen, every step verified by a READ",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("api build", { priority: "high", tags: ["gate", "api"], body: "first line" });


        const shown = await call(`/items/${id}`);
        expect(shown.status).toBe(200);
        expect(shown.body.item.title).toBe("api build");
        expect(shown.body.item.effective_priority).toBe("high");
        expect([...shown.body.item.tags].sort(byCodeUnit)).toEqual(["api", "gate"]);


        const noted = await call(`/items/${id}/notes`, { body: { text: "a second thought" } });
        expect(noted.status).toBe(200);
        expect(noted.body.body).toContain("a second thought");
        expect(noted.body.body).toContain("first line");
        expect((await call(`/items/${id}`)).body.item.body).toBe(noted.body.body);


        const tagged = await call(`/items/${id}/tags`, { body: { add: ["shipped"], remove: ["gate"] } });
        expect([...tagged.body.tags].sort(byCodeUnit)).toEqual(["api", "shipped"]);
        expect([...(await call(`/items/${id}`)).body.item.tags].sort(byCodeUnit)).toEqual(["api", "shipped"]);


        const started = await call(`/items/${id}/state`, { body: { action: "start" } });
        expect(started.body.status).toBe("in_progress");
        expect((await call(`/items/${id}`)).body.item.status).toBe("in_progress");


        const closed = await call(`/items/${id}/close`, { body: {} });
        expect(closed.status).toBe(200);
        expect(closed.body.status).toBe("done");
        expect(closed.body.issue).toBeNull();
        expect(closed.body.skipped).toBe("no-link");
        expect(closed.body.issue_error).toBeNull();
        const afterClose = await call(`/items/${id}`);
        expect(afterClose.body.item.status).toBe("done");
        expect(afterClose.body.item.closed_at).not.toBeNull();


        const reopened = await call(`/items/${id}/reopen`, { body: {} });
        expect(reopened.body.status).not.toBe("done");
        expect((await call(`/items/${id}`)).body.item.closed_at).toBeNull();
      });
    },
    BUDGET,
  );

  test(
    "block carries a reason, unblock clears it, and each is visible to the next reader",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("blocked work");

        const noReason = await call(`/items/${id}/state`, { body: { action: "block" } });
        expect(noReason.status).toBe(400);
        expect((noReason.body as ObApiErrorBody).error.code).toBe("invalid_request");

        expect((await call(`/items/${id}`)).body.item.status).not.toBe("blocked");

        const blocked = await call(`/items/${id}/state`, {
          body: { action: "block", reason: "waiting on the tunnel", owner: "alex-example" },
        });
        expect(blocked.body.status).toBe("blocked");
        const shown = await call(`/items/${id}`);
        expect(shown.body.item.block_reason).toBe("waiting on the tunnel");
        expect(shown.body.item.block_owner).toBe("alex-example");

        const unblocked = await call(`/items/${id}/state`, { body: { action: "unblock" } });
        expect(unblocked.body.status).toBe("open");
        expect((await call(`/items/${id}`)).body.item.block_reason).toBeNull();


        const again = await call(`/items/${id}/state`, { body: { action: "unblock" } });
        expect(again.status).toBe(409);
        expect((again.body as ObApiErrorBody).error.code).toBe("refused");
      });
    },
    BUDGET,
  );

  test(
    "the generic state verb REFUSES 'done' by name, and the item is left open",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("must not half-close");
        const res = await call(`/items/${id}/state`, { body: { action: "set", status: "done" } });
        expect(res.status).toBe(409);
        const message = (res.body as ObApiErrorBody).error.message;
        expect(message).toContain("linked GitHub issue");
        expect(message).toContain(`/items/${id}/close`);

        const after = await call(`/items/${id}`);
        expect(after.body.item.status).not.toBe("done");
        expect(after.body.item.closed_at).toBeNull();
      });
    },
    BUDGET,
  );

  test(
    "an unknown item is a 404 on every path that names one",
    async () => {
      await withApi(async ({ call }) => {
        const cases: Array<[string, Record<string, unknown> | undefined]> = [
          ["/items/999999", undefined],
          ["/items/999999/close", {}],
          ["/items/999999/reopen", {}],
          ["/items/999999/state", { action: "start" }],
          ["/items/999999/notes", { text: "x" }],
          ["/items/999999/tags", { add: ["x"] }],
        ];
        for (const [path, body] of cases) {
          const res = await call(path, body === undefined ? {} : { body });
          expect({ path, status: res.status }).toEqual({ path, status: 404 });
          expect({ path, code: (res.body as ObApiErrorBody).error.code }).toEqual({ path, code: "not_found" });
        }
      });
    },
    BUDGET,
  );

  test(
    "GET /next is the worklist, its order is stable, and its triage count is a NUMBER",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const low = await makeItem("low priority thing", { priority: "low" });
        const urgent = await makeItem("urgent thing", { priority: "urgent" });

        const res = await call("/next");
        expect(res.status).toBe(200);
        const ids = (res.body.items as Array<{ id: string }>).map((i) => i.id);
        expect(ids).toContain(urgent);
        expect(ids).toContain(low);
        expect(ids.indexOf(urgent)).toBeLessThan(ids.indexOf(low));


        expect(typeof res.body.triage_count).toBe("number");



        const again = await call("/next");
        expect((again.body.items as Array<{ id: string }>).map((i) => i.id)).toEqual(ids);
      });
    },
    BUDGET,
  );

  test(
    "GET /items filters and caps, and refuses a query it cannot honour rather than ignoring it",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("filterable", { tags: ["filter-me"], priority: "medium" });
        await makeItem("not filterable");

        const byTag = await call("/items?tag=filter-me");
        expect((byTag.body.items as Array<{ id: string }>).map((i) => i.id)).toEqual([id]);

        const byPriority = await call("/items?priority=medium&tag=filter-me");
        expect((byPriority.body.items as Array<{ id: string }>).map((i) => i.id)).toEqual([id]);

        const capped = await call("/items?open=true&limit=1");
        expect((capped.body.items as unknown[]).length).toBe(1);


        const none = await call("/items?tag=filter-me&priority=urgent");
        expect(none.body.items).toEqual([]);



        for (const q of ["priority=enormous", "limit=-1", "limit=x", "by=whatever", "open=maybe"]) {
          const res = await call(`/items?${q}`);
          expect({ q, status: res.status }).toEqual({ q, status: 400 });
        }
      });
    },
    BUDGET,
  );

  test(
    "GET /search finds what was written through the API, and refuses an empty query",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("cloudflare tunnel plumbing");
        const found = await call("/search?q=cloudflare");
        expect(found.status).toBe(200);
        expect((found.body.items as Array<{ id: string }>).map((i) => i.id)).toContain(id);
        expect(found.body.query).toBe("cloudflare");

        const empty = await call("/search");
        expect(empty.status).toBe(400);
        expect((empty.body as ObApiErrorBody).error.code).toBe("invalid_request");
      });
    },
    BUDGET,
  );

  test(
    "GET /status is the rollup, and GET /health names the engine actually being fronted",
    async () => {
      await withApi(async ({ call }) => {
        const res = await call("/status");
        expect(res.status).toBe(200);
        const rollup = res.body.status;
        for (const key of ["agents", "needs_review", "in_flight_prs", "blocked", "focus", "journal"]) {
          expect({ key, isArray: Array.isArray(rollup[key]) }).toEqual({ key, isArray: true });
        }
        expect((await call("/health")).body).toEqual({ ok: true, store: "postgres" });
      });
    },
    BUDGET,
  );

  test(
    "a bad body is refused by field, and the store is untouched",
    async () => {
      await withApi(async ({ call, raw }) => {
        const before = ((await call("/items?open=true")).body.items as unknown[]).length;
        const bodies: Array<Record<string, unknown>> = [
          { title: "no type" },
          { type: "task" },
          { type: "task", title: "" },
          { type: "task", title: "x", tags: "not-an-array" },


          { type: "task", title: "x", triage: "1" },
          { type: "task", title: "x", priority: "enormous" },
          { type: "nonsense", title: "x" },


          { type: "task", title: "x", status: "nearly-done" },
        ];
        for (const body of bodies) {
          const res = await call("/items", { body });
          expect({ body, status: res.status }).toEqual({ body, status: 400 });
        }
        expect(((await call("/items?open=true")).body.items as unknown[]).length).toBe(before);

        const notJson = await raw("/items", {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          body: "{ not json",
        });
        expect(notJson.status).toBe(400);
      });
    },
    BUDGET,
  );
});

describe("coordination over the API (352)", () => {
  test(
    "registering an agent CLAIMS its ticket, refuses a second session, and done releases it",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const ticket = await makeItem("a ticket two sessions want");

        const first = await call("/agents", {
          body: { action: "register", id: "builder-a", ticket, status: "working", branch: "build-a", ttl_s: 600 },
        });
        expect(first.status).toBe(200);
        expect(first.body.agent.id).toBe("builder-a");
        expect(first.body.ticket_lease).toBe(`ticket:${ticket}`);


        const held = await call("/leases");
        const row = (held.body.leases as Array<{ resource: string; holder: string; expired: boolean }>).find(
          (l) => l.resource === `ticket:${ticket}`,
        );
        expect(row?.holder).toBe("builder-a");

        expect(typeof row?.expired).toBe("boolean");
        expect(row?.expired).toBe(false);


        const second = await call("/agents", { body: { action: "register", id: "builder-b", ticket, ttl_s: 600 } });
        expect(second.status).toBe(409);
        expect((second.body as ObApiErrorBody).error.message).toContain("builder-a");

        expect((await call("/agents")).body.agents.map((a: { id: string }) => a.id)).not.toContain("builder-b");


        const refresh = await call("/agents", {
          body: { action: "register", id: "builder-a", status: "readying", ttl_s: 600 },
        });
        expect(refresh.body.agent.status).toBe("readying");
        expect(refresh.body.agent.ticket).toBe(ticket);
        expect(refresh.body.ticket_lease).toBe(`ticket:${ticket}`);


        const ghost = await call("/agents", { body: { action: "heartbeat", id: "builder-ghost" } });
        expect(ghost.status).toBe(404);
        expect((await call("/agents")).body.agents.map((a: { id: string }) => a.id)).not.toContain("builder-ghost");


        const done = await call("/agents", { body: { action: "done", id: "builder-a" } });
        expect(done.body.found).toBe(true);
        expect(done.body.released).toContain(`ticket:${ticket}`);
        expect((await call("/leases")).body.leases.map((l: { resource: string }) => l.resource)).not.toContain(
          `ticket:${ticket}`,
        );
        const now = await call("/agents", { body: { action: "register", id: "builder-b", ticket, ttl_s: 600 } });
        expect(now.status).toBe(200);
        expect(now.body.ticket_lease).toBe(`ticket:${ticket}`);
      });
    },
    BUDGET,
  );

  test(
    "a register's `status` and the mirror's `run` are separate fields, one writer each (1189)",
    async () => {
      await withApi(async ({ call }) => {

        const self = await call("/agents", { body: { action: "register", id: "builder-self", ttl_s: 600 } });
        expect(self.body.agent.status).toBe("working");
        expect(self.body.agent.run).toBeNull();



        await call("/agents", { body: { action: "register", id: "builder-self", status: "needs-human", ttl_s: 600 } });
        const mirrored = await call("/agents", {
          body: { action: "register", id: "builder-self", run: "running", launcher: "t3", ttl_s: 600 },
        });
        expect(mirrored.body.agent.status).toBe("needs-human");
        expect(mirrored.body.agent.run).toBe("running");



        const recreated = await call("/agents", {
          body: { action: "register", id: "builder-mirror-only", run: "completed", launcher: "t3", ttl_s: 600 },
        });
        expect(recreated.body.agent.status).toBeNull();
        expect(recreated.body.agent.run).toBe("completed");
      });
    },
    BUDGET,
  );

  test(
    "set-run writes `run` on an existing row only, and moves the heartbeat only while the run is active (OB-1923)",
    async () => {
      await withApi(async ({ call, store }) => {

        const ghost = await call("/agents", { body: { action: "set-run", id: "builder-ghost", run: "running" } });
        expect(ghost.status).toBe(200);
        expect(ghost.body.found).toBe(false);
        expect(ghost.body.agent).toBeNull();
        expect((await call("/agents?all=1")).body.agents.map((a: { id: string }) => a.id)).not.toContain("builder-ghost");


        expect((await call("/agents", { body: { action: "set-run", id: "builder-ghost" } })).status).toBe(400);

        await call("/agents", { body: { action: "register", id: "builder-r", status: "working", ttl_s: 600 } });
        const OLD = "2020-01-01T00:00:00.000Z";
        const age = () => store.q.update(store.t.agent).set({ heartbeat_at: OLD }).where(eq(store.t.agent.id, "builder-r"));

        await age();
        const active = await call("/agents", { body: { action: "set-run", id: "builder-r", run: "running" } });
        expect(active.body.found).toBe(true);
        expect(active.body.agent.run).toBe("running");
        expect(active.body.agent.status).toBe("working");
        expect(active.body.agent.heartbeat_at).not.toBe(OLD);

        await age();
        const finished = await call("/agents", { body: { action: "set-run", id: "builder-r", run: "completed" } });
        expect(finished.body.agent.run).toBe("completed");
        expect(finished.body.agent.heartbeat_at).toBe(OLD);
      });
    },
    BUDGET,
  );

  test(
    "leases acquire, refuse a live foreign holder, heartbeat only what is held, and release",
    async () => {
      await withApi(async ({ call }) => {
        const resource = "worktree:/tmp/some-checkout";
        const encoded = encodeURIComponent(resource);

        const got = await call("/leases", { body: { resource, holder: "architect-acme", ttl_s: 1800 } });



        expect({ resource: got.body.resource, ok: got.body.ok, holder: got.body.holder }).toEqual({
          resource,
          ok: true,
          holder: "architect-acme",
        });

        const denied = await call("/leases", { body: { resource, holder: "architect-other", ttl_s: 1800 } });

        expect({ resource: denied.body.resource, ok: denied.body.ok, holder: denied.body.holder }).toEqual({
          resource,
          ok: false,
          holder: "architect-acme",
        });


        const beat = await call("/leases", {
          body: { resource, holder: "architect-acme", ttl_s: 1800, heartbeat: true },
        });
        expect(beat.body.ok).toBe(true);
        const beatUnheld = await call("/leases", {
          body: { resource: "worktree:/tmp/never-taken", holder: "architect-acme", ttl_s: 1800, heartbeat: true },
        });
        expect(beatUnheld.body.ok).toBe(false);
        expect((await call("/leases")).body.leases.map((l: { resource: string }) => l.resource)).not.toContain(
          "worktree:/tmp/never-taken",
        );


        const wrong = await call(`/leases/${encoded}?holder=architect-other`, { method: "DELETE" });
        expect(wrong.body.released).toBe(false);
        expect((await call("/leases")).body.leases.map((l: { resource: string }) => l.resource)).toContain(resource);

        const right = await call(`/leases/${encoded}?holder=architect-acme`, { method: "DELETE" });
        expect(right.body.released).toBe(true);
        expect((await call("/leases")).body.leases.map((l: { resource: string }) => l.resource)).not.toContain(
          resource,
        );


        expect((await call(`/leases/${encoded}`, { method: "DELETE" })).status).toBe(400);
      });
    },
    BUDGET,
  );
});

describe("the coordination endpoints phase B needed (352b)", () => {
  test(
    "the lease responses carry `recorded`, so a refusal can say WHO holds it",
    async () => {
      await withApi(async ({ call }) => {
        const resource = "worktree:/tmp/recorded-checkout";
        const encoded = encodeURIComponent(resource);

        const got = await call("/leases", { body: { resource, holder: "architect-acme", ttl_s: 1800 } });
        expect(got.body.ok).toBe(true);
        expect(got.body.recorded.holder).toBe("architect-acme");


        expect(typeof got.body.recorded.expired).toBe("boolean");
        expect(got.body.recorded.expired).toBe(false);


        const denied = await call("/leases", { body: { resource, holder: "architect-other", ttl_s: 1800 } });
        expect(denied.body.ok).toBe(false);
        expect(denied.body.recorded.holder).toBe("architect-acme");



        const beat = await call("/leases", {
          body: { resource, holder: "architect-other", ttl_s: 1800, heartbeat: true },
        });
        expect(beat.body.ok).toBe(false);
        expect(beat.body.recorded.holder).toBe("architect-acme");


        const wrong = await call(`/leases/${encoded}?holder=architect-other`, { method: "DELETE" });
        expect(wrong.body.released).toBe(false);
        expect(wrong.body.recorded.holder).toBe("architect-acme");



        const right = await call(`/leases/${encoded}?holder=architect-acme`, { method: "DELETE" });
        expect(right.body.released).toBe(true);
        expect(right.body.recorded).toBeNull();

        expect((await call("/leases")).body.leases.map((l: { resource: string }) => l.resource)).not.toContain(resource);


        const untaken = await call("/leases", {
          body: { resource: "worktree:/tmp/untaken", holder: "architect-acme", ttl_s: 1800, heartbeat: true },
        });
        expect(untaken.body.ok).toBe(false);
        expect(untaken.body.recorded).toBeNull();
      });
    },
    BUDGET,
  );

  test(
    "GET /agents/active answers StayAwake, and its count is a NUMBER",
    async () => {
      await withApi(async ({ call }) => {
        const quiet = await call("/agents/active");
        expect(quiet.status).toBe(200);
        expect(quiet.body).toEqual({ active: false, count: 0, within_min: 20 });


        expect(typeof quiet.body.count).toBe("number");
        expect(typeof quiet.body.active).toBe("boolean");

        await call("/agents", { body: { action: "register", id: "builder-awake", status: "working", ttl_s: 900 } });
        const busy = await call("/agents/active");
        expect(busy.body).toEqual({ active: true, count: 1, within_min: 20 });
        expect(typeof busy.body.count).toBe("number");


        expect((await call("/agents/active?within_min=5")).body).toEqual({ active: true, count: 1, within_min: 5 });



        for (const q of ["within_min=0", "within_min=-5", "within_min=soon"]) {
          const res = await call(`/agents/active?${q}`);
          expect({ q, status: res.status }).toEqual({ q, status: 400 });
        }

        expect((await call("/agents/active", { token: null })).status).toBe(401);
      });
    },
    BUDGET,
  );
});

describe("the config table over the API (server is the source of truth)", () => {
  test(
    "set writes through one endpoint and reads back through another; a missing key reads null",
    async () => {
      await withApi(async ({ call }) => {
        const before = await call("/config?key=spinoff_engine");
        expect(before.status).toBe(200);
        expect(before.body).toEqual({ config: [{ key: "spinoff_engine", value: null }] });

        const set = await call("/config", { body: { key: "spinoff_engine", value: "opencode" } });
        expect(set.status).toBe(200);
        expect(set.body).toEqual({ key: "spinoff_engine", value: "opencode" });

        const after = await call("/config?key=spinoff_engine");
        expect(after.body.config[0].value).toBe("opencode");


        const listed = await call("/config");
        const row = listed.body.config.find((r: { key: string }) => r.key === "spinoff_engine");
        expect(row.value).toBe("opencode");
      });
    },
    BUDGET,
  );
});

describe("the ob<->issue pairs over the API (169)", () => {
  test(
    "link writes a pair, list reads it back, unlink clears it",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const id = await makeItem("pair me with gh#166");

        const link = await call("/issues/link", { body: { item_id: id, number: 166 } });
        expect(link.status).toBe(200);

        expect(link.body).toEqual({
          id,
          issue: 166,
          repo: "owner/acme",
          url: "https://github.com/owner/acme/issues/166",
        });


        const listed = await call("/issues");
        expect(listed.status).toBe(200);
        expect(listed.body.issues).toEqual([
          { id, status: "open", title: "pair me with gh#166", issue: 166, repo: "owner/acme" },
        ]);

        const unlink = await call("/issues/unlink", { body: { item_id: id } });
        expect(unlink.status).toBe(200);
        expect(unlink.body).toEqual({
          id,
          kind: "issue",
          issue: 166,
          linear_id: null,
          url: "https://github.com/owner/acme/issues/166",
        });

        const after = await call("/issues");
        expect(after.body.issues).toEqual([]);
      });
    },
    BUDGET,
  );

  test(
    "an issue already paired with a DIFFERENT item refuses (409), naming the holder",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const first = await makeItem("already linked");
        const second = await makeItem("wants the same issue");

        const ok = await call("/issues/link", { body: { item_id: first, number: 166 } });
        expect(ok.status).toBe(200);

        const clash = await call("/issues/link", { body: { item_id: second, number: 166 } });
        expect(clash.status).toBe(409);
        expect(clash.body.error.code).toBe("refused");
        expect(clash.body.error.message).toContain(`already linked to ob ${first}`);


        const listed = await call("/issues");
        expect(listed.body.issues.map((i: { id: string }) => i.id)).toEqual([first]);
      });
    },
    BUDGET,
  );

  test(
    "a missing item is a 404, and unlink on a bare item clears nothing",
    async () => {
      await withApi(async ({ call, makeItem }) => {
        const missing = await call("/issues/link", { body: { item_id: "nope", number: 2 } });
        expect(missing.status).toBe(404);

        const id = await makeItem("no reference yet");
        const unlink = await call("/issues/unlink", { body: { item_id: id } });
        expect(unlink.status).toBe(200);
        expect(unlink.body).toEqual({ id, kind: null, issue: null, linear_id: null, url: null });
      });
    },
    BUDGET,
  );
});
