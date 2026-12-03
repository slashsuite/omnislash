// Every route goes to the one API base the client was given, including each class of route that once went to a
// second server. Offline: the server is a real Bun server bound to 127.0.0.1 and nothing else.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApiClient, ApiError } from "../src/api/client.ts";
import { ACCESS_CLIENT_ID_ENV, ACCESS_CLIENT_SECRET_ENV, ACCESS_FILE_ENV } from "../src/api/config.ts";

const TOKEN = "single-base-token-value-must-never-print";

interface Seen {
  method: string;
  path: string;
  auth: string | null;
  accessId: string | null;
  accessSecret: string | null;
}

interface Fake {
  url: string;
  seen: Seen[];
  server: ReturnType<typeof Bun.serve>;
  reply: { status: number; body: string };
}

function fakeServer(): Fake {
  const seen: Seen[] = [];
  const reply = { status: 200, body: "{}" };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        path: url.pathname,
        auth: req.headers.get("authorization"),
        accessId: req.headers.get("cf-access-client-id"),
        accessSecret: req.headers.get("cf-access-client-secret"),
      });
      return new Response(reply.body, { status: reply.status, headers: { "content-type": "application/json" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, seen, server, reply };
}

type Call = (c: ApiClient) => Promise<unknown>;

// One route from each class that used to be sent elsewhere, and one that never was.
const CALLS: Array<{ what: string; method: string; path: string; call: Call }> = [
  { what: "a team role route", method: "GET", path: "/api/ob/teams/alpha/runs", call: (c) => c.roleRuns("alpha") },
  { what: "a project status route", method: "GET", path: "/api/ob/next", call: (c) => c.next() },
  { what: "an overnight route", method: "GET", path: "/api/ob/overnight/runs", call: (c) => c.overnightRuns() },
  { what: "the tag counts", method: "GET", path: "/api/ob/tags", call: (c) => c.tagCounts() },
  { what: "a spinoff phase write", method: "POST", path: "/api/ob/spinoffs/phase", call: (c) => c.setSpinoffPhase({ id: 1, phase: "pr_ci" }) },
  { what: "a schedule route", method: "GET", path: "/api/ob/schedules", call: (c) => c.schedules(true) },
  { what: "the night lock", method: "GET", path: "/api/ob/night", call: (c) => c.night() },
  { what: "a plain route", method: "GET", path: "/api/ob/teams", call: (c) => c.teams() },
];

const ENV_KEYS = [ACCESS_CLIENT_ID_ENV, ACCESS_CLIENT_SECRET_ENV, ACCESS_FILE_ENV];
let saved: Record<string, string | undefined>;
let base: Fake;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  // No Access file either: the default path in the home directory must not leak into these tests.
  process.env[ACCESS_FILE_ENV] = "/nonexistent/access.json";
  base = fakeServer();
});

afterEach(() => {
  void base.server.stop(true);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("one API base", () => {
  test("each class of route reaches the base", async () => {
    const client = new ApiClient({ base: base.url, token: TOKEN });
    for (const { what, method, path, call } of CALLS) {
      await call(client);
      const last = base.seen.at(-1);
      expect(last?.method, what).toBe(method);
      expect(last?.path, what).toBe(path);
    }
    expect(base.seen).toHaveLength(CALLS.length);
  });

  test("the base gets the bearer token and the Access pair on every class of route", async () => {
    process.env[ACCESS_CLIENT_ID_ENV] = "access-id-single";
    process.env[ACCESS_CLIENT_SECRET_ENV] = "access-secret-single";
    const client = new ApiClient({ base: base.url, token: TOKEN });
    for (const { call } of CALLS) await call(client);
    for (const seen of base.seen) {
      expect(seen.auth).toBe(`Bearer ${TOKEN}`);
      expect(seen.accessId).toBe("access-id-single");
      expect(seen.accessSecret).toBe("access-secret-single");
    }
  });

  test("an error names the base and scrubs the token", async () => {
    Object.assign(base.reply, { status: 500, body: `the host failed while holding ${TOKEN}` });
    const client = new ApiClient({ base: base.url, token: TOKEN });
    const err = await client.roleRuns("alpha").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    const message = (err as ApiError).message;
    expect(message).toContain(base.url);
    expect(message).not.toContain(TOKEN);
    expect(message).toContain("<redacted>");
  });
});
