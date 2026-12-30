import { AsyncLocalStorage } from "node:async_hooks";
import { countersPath, emptyCounters } from "./world.ts";
import { fileURLToPath } from "node:url";
import { eq } from "../../cli/src/db/orm.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import type { Store } from "../../cli/src/db/store.ts";

export async function serveStore(store: Store, port: number, domain: string) {
  provideStore(async () => store);
  // Only instrument the disposable Playwright server. The sidecar polls
  // independently, including when no page has subscribed.
  const request = new AsyncLocalStorage<boolean>();
  let counts = emptyCounters();
  const env = process.env;
  process.env = new Proxy(env, {
    get(target, key) {
      if (request.getStore() && key === "OB_MODELS_FILE") counts.host++;
      return Reflect.get(target, key);
    },
  });
  const session = (store.q as unknown as { session: { logger: { logQuery(sql: string, params: unknown[]): void } } }).session;
  const logger = session.logger;
  session.logger = { logQuery(sql, params) {
    if (!request.getStore()) { counts.sidecar++; return; }
    const table = /(?:from|update|into) ["`]?([a-z_]+)/i.exec(sql)?.[1] ?? "unknown";
    const write = /^(insert|update|delete)/i.test(sql);
    const hasTest = params.some(p => typeof p === "string" && (p === "test" || /(?:^|:)TEST-\d+/.test(p)));
    const hasLive = params.some(p => typeof p === "string" && (p === "live" || /(?:^|:)PRJ-\d+/.test(p)));
    if (write && !(table === "held_input" && hasTest && !hasLive)) counts.writes++;
    if (["signin_person", "signin_session", "staff_role", "staff_grant"].includes(table) ||
      (["config", "secret"].includes(table) && params.some(p => typeof p === "string" && /^jasper[-_]/.test(p)))) {
      counts.shared++;
      return;
    }
    if (table === "project_group") counts.groups++;
    if (["jasper_link", "incident", "incident_detail"].includes(table)) counts.incidents++;
    // Planning records reference the fixture tracker and snapshot by ID.
    const scopeHistory = table === "event" && params[1] === "scope.changed" && params.length > 2 &&
      params.slice(2).every(id => typeof id === "string" && store.sqlite?.query(
        "select 1 from planning_detail where item_id = ? and initiative like 'TEST-%' and kind = 'scope'",
      ).get(id));
    if (!hasLive && (hasTest || scopeHistory || (table === "project" && params.includes("intake")))) {
      counts.test++;
      return;
    }
    counts.live++;
    if (!counts.tables.includes(table)) counts.tables.push(table);
  } };

  const ssr = (await import(fileURLToPath(new URL("../dist/server/server.js", import.meta.url)))).default as {
    fetch: (req: Request) => Response | Promise<Response>;
  };
  const sidecar = createSidecar({ store: async () => store, pollMs: 500 });
  const handler = createObHandler({
    clientDir: fileURLToPath(new URL("../dist/client", import.meta.url)),
    ssr,
    sidecar,
    swSource: null,
    jasperAuth: {
      domain: async () => domain,
      async load() { throw new Error("Unexpected OAuth"); },
      async fetch() { throw new Error("Unexpected network request"); },
    },
  });

  const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 255, websocket: handler.websocket,
    async fetch(req, srv) {
      const path = new URL(req.url).pathname;
      if (path === countersPath) {
        if (req.method === "POST") counts = emptyCounters();
        if (req.method === "POST" && new URL(req.url).search === "?calibrate") {
          // Exercise the write detector without changing a record or running a job.
          const jobs = store.t.scheduledJob;
          await request.run(true, async () => {
            await store.q.update(jobs).set({ name: "unused" }).where(eq(jobs.name, "missing-fixture-job"));
          });
        }
        return Response.json(counts);
      }
      if (path === "/api/realtime") {
        counts.sockets++;
        return handler.fetch(req, srv);
      }
      if (path.startsWith("/_serverFn/")) counts.functions++;
      if (req.method === "POST") counts.posts++;
      return request.run(true, () => handler.fetch(req, srv));
    }, });
  return {
    url: server.url.origin,
    async stop() {
      process.env = env;
      session.logger = logger;
      sidecar.stop();
      await server.stop(true);
    },
  };
}
