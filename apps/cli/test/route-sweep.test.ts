// The route sweep: every GET route asked of a server, sorted into served, gap, refused and fault.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OB_API_PREFIX, OB_API_ROUTES, matchApiRoute } from "../src/api/contract.ts";
import { ApiClient, path as clientPaths } from "../src/api/client.ts";
import { createObApi } from "../src/api/server.ts";
import { openStore } from "../src/db/store.ts";
import { classify, planSweep, runSweep, sweep } from "../src/api/route-sweep.ts";

const TOKEN = "route-sweep-test-token";
const dir = mkdtempSync(join(tmpdir(), "ob-route-sweep-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const REPO = join(import.meta.dir, "..", "..", "..");

function captured(): { lines: string[]; out: (line: string) => void } {
  const lines: string[] = [];
  return { lines, out: (line) => lines.push(line) };
}

test("every client path matches a contract template", () => {
  const methods = [...new Set(OB_API_ROUTES.map((route) => route.method))];
  const missing: string[] = [];
  for (const entry of Object.values(clientPaths)) {
    const path = typeof entry === "string" ? entry : entry("sample/id");
    expect(path).toStartWith("/");
    const segments = path.slice(1).split("/");
    if (!methods.some((method) => matchApiRoute(method, segments))) missing.push(path);
  }
  expect(missing).toEqual([]);
});

test("deployment status and recording are admin only and only status is probed", async () => {
  const calls: string[] = [];
  const client = new ApiClient({
    base: "https://example.invalid",
    token: TOKEN,
    transport: async ({ method, url }) => {
      calls.push(`${method} ${new URL(url).pathname}`);
      return { status: 200, body: "{}" };
    },
  });
  await client.deploys();
  await client.deployRecord({ target: "test", host: "test", unit: "test", sha: "abc", result: "ok" });
  expect(calls).toEqual([`GET ${OB_API_PREFIX}/deploys`, `POST ${OB_API_PREFIX}/deploys`]);

  const routes = OB_API_ROUTES.filter((route) => route.path === "/deploys");
  expect(routes.map((route) => route.method).sort()).toEqual(["GET", "POST"]);
  for (const route of routes) {
    expect(route.family).toBe("deploys");
    expect(route.scoped).toBeUndefined();
  }
  const probes = planSweep().probes.filter((probe) => probe.path === "/deploys");
  expect(probes.map(({ route }) => route.method)).toEqual(["GET"]);
});

describe("planSweep", () => {
  test("plans every GET route and nothing else, each path matching its own route", () => {
    const plan = planSweep();
    const gets = OB_API_ROUTES.filter((r) => r.method === "GET");
    expect(plan.probes.length + plan.skipped.length).toBe(gets.length);
    for (const { route, path } of plan.probes) {
      expect(route.method).toBe("GET");
      expect(path).not.toContain(":");
      const segments = path.split("/").filter((s) => s.length > 0);
      expect(matchApiRoute("GET", segments), path).toBe(route);
    }
  });

  test("skips exactly the two Google browser routes, each with a reason", () => {
    const { skipped } = planSweep();
    expect(skipped.map((s) => s.route.path).sort()).toEqual(["/google/auth", "/google/callback"]);
    for (const s of skipped) expect(s.reason.length).toBeGreaterThan(0);
  });
});

describe("classify", () => {
  test("unknown_endpoint is a gap; any other answer below 500 but a 401 or 403 is served", () => {
    expect(classify(404, JSON.stringify({ error: { code: "unknown_endpoint", message: "x" } }))).toEqual({ kind: "gap" });
    expect(classify(404, JSON.stringify({ error: { code: "not_found", message: "x" } }))).toEqual({ kind: "served" });
    expect(classify(400, JSON.stringify({ error: { code: "invalid_request", message: "x" } }))).toEqual({ kind: "served" });
    expect(classify(403, JSON.stringify({ error: { code: "forbidden", message: "x" } })).kind).toBe("refused");
    expect(classify(200, JSON.stringify({ ok: true }))).toEqual({ kind: "served" });
  });

  test("a 5xx or a body that is not JSON is a fault", () => {
    expect(classify(500, JSON.stringify({ error: { code: "internal", message: "boom" } }))).toEqual({ kind: "fault", why: "500 internal: boom" });
    expect(classify(504, JSON.stringify({ error: { code: "timeout", message: "slow" } })).kind).toBe("fault");
    expect(classify(200, "<html>proxy</html>").kind).toBe("fault");
  });
});

describe("runSweep against a server", () => {
  test("a route the server does not serve is reported by path and the exit is 1; a 500 is a fault", async () => {
    const seen: { method: string; auth: string | null }[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push({ method: req.method, auth: req.headers.get("authorization") });
        const path = new URL(req.url).pathname.slice(OB_API_PREFIX.length);
        if (path === "/standup/latest") return Response.json({ error: { code: "unknown_endpoint", message: "no" } }, { status: 404 });
        if (path === "/status") return Response.json({ error: { code: "internal", message: "boom" } }, { status: 500 });
        return Response.json({ ok: true });
      },
    });
    try {
      const { lines, out } = captured();
      const code = await runSweep([`http://127.0.0.1:${server.port}`], { token: TOKEN, access: null, out });
      expect(code).toBe(1);
      expect(lines.filter((l) => l.startsWith("gap"))).toEqual([`gap    GET ${OB_API_PREFIX}/standup/latest  not served (unknown_endpoint)`]);
      expect(lines.filter((l) => l.startsWith("fault"))).toEqual([`fault  GET ${OB_API_PREFIX}/status  500 internal: boom`]);
      expect(lines.at(-1)).toContain("1 gaps, 0 refused, 1 faults, 2 skipped");
      expect(new Set(seen.map((s) => s.method))).toEqual(new Set(["GET"]));
      expect(seen.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
      expect(lines.join("\n")).not.toContain(TOKEN);
    } finally {
      void server.stop(true);
    }
  });

  test.each([
    [401, "json"],
    [401, "html"],
    [403, "json"],
    [403, "html"],
  ] as const)("one route answered %i with a %s body is reported as refused and the exit is 1", async (status, kind) => {
    const { lines, out } = captured();
    const code = await runSweep(["http://api-host.local"], {
      token: TOKEN,
      access: null,
      out,
      fetch: async (url) => {
        if (!url.endsWith(`${OB_API_PREFIX}/status`)) return Response.json({ ok: true });
        return kind === "json" ? Response.json({ error: { code: "forbidden", message: "no" } }, { status }) : new Response("<html>Access</html>", { status });
      },
    });
    expect(code).toBe(1);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(`refused GET ${OB_API_PREFIX}/status  ${status}`);
    expect(lines[1]).toContain("0 gaps, 1 refused, 0 faults");
  });

  test("a server that answers no route at all is a fault per route, not served", async () => {
    const result = await sweep("http://sweep.invalid", {
      token: TOKEN,
      fetch: () => Promise.reject(new Error(`connect refused with ${TOKEN}`)),
    });
    expect(result.served).toEqual([]);
    expect(result.faults.length).toBe(planSweep().probes.length);
    expect(result.faults[0]!.why).not.toContain(TOKEN);
  });

  test("this checkout's own API serves every route it lists (exit 0)", async () => {
    const store = await openStore({ kind: "sqlite", path: join(dir, "self.sqlite"), create: true });
    const api = createObApi({
      store: async () => store,
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
    });
    const { lines, out } = captured();
    const code = await runSweep(["http://api-host.local"], {
      token: TOKEN,
      access: null,
      out,
      fetch: (url, init) => api(new Request(url, init)),
    });
    expect(lines.filter((l) => !l.startsWith("http"))).toEqual([]);
    expect(code).toBe(0);
  });
});

describe("usage", () => {
  test("no url, two urls or a url that is not one exits 2 and asks nothing", async () => {
    let asked = 0;
    const fetch = () => {
      asked++;
      return Promise.resolve(Response.json({}));
    };
    expect(await runSweep([], { token: TOKEN, fetch, out: () => {} })).toBe(2);
    expect(await runSweep(["http://a", "http://b"], { token: TOKEN, fetch, out: () => {} })).toBe(2);
    expect(await runSweep(["not a url"], { token: TOKEN, fetch, out: () => {} })).toBe(2);
    expect(asked).toBe(0);
  });

  test("the script with no url prints the usage and exits 2", () => {
    const run = Bun.spawnSync(["bun", join(REPO, "scripts", "route-sweep.ts")], { stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain("usage: bun scripts/route-sweep.ts <base-url>");
  });
});
