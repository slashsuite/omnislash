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
  // Bind each request to its original observation window, even if an
  // abandoned page finishes loading actions after the next reset.
  let current = emptyCounters();
  const observation = () => ({ counts: current, trackers: new Set<string>(), documents: new Map<string, string>() });
  const request = new AsyncLocalStorage<ReturnType<typeof observation>>();
  const env = process.env;
  process.env = new Proxy(env, {
    get(target, key) {
      const active = request.getStore();
      if (active && key === "OB_MODELS_FILE") active.counts.host++;
      return Reflect.get(target, key);
    },
  });
  const session = (store.q as unknown as { session: { logger: { logQuery(sql: string, params: unknown[]): void } } }).session;
  const logger = session.logger;
  session.logger = { logQuery(sql, params) {
    const active = request.getStore();
    if (!active) { current.sidecar++; return; }
    const { counts, trackers, documents } = active;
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
    // Derive indirect IDs from the Test releases queried in this request.
    // Both fixtures use the intake tracker, so a tracker alone cannot prove
    // ownership of a document. Check the pack link and the actual item too.
    const [first, second, doc, owner, type] = params;
    if (table === "pack_revision" && !write && !hasLive && typeof first === "string" && /^TEST-\d+\/R\d+$/.test(first)) {
      const links = store.sqlite?.query<{ tracker: string; document: string | null }, [string]>(`
        select distinct plan.project_id as tracker, ref.id as document
        from initiative_release r join initiative i on i.key = r.initiative_key
        join planning_detail d on d.initiative = i.key join item plan on plan.id = d.item_id
        left join pack_revision p on p.release_id = r.id
        left join item ref on ref.id = json_extract(p.record, '$.evidence.document')
          and ref.project_id = plan.project_id and ref.type = 'reference'
        where r.id = ? and i.workspace = 'test' and plan.project_id in ('intake', 'jasper-test')
      `).all(first);
      for (const link of links ?? []) {
        trackers.add(link.tracker);
        if (link.document) documents.set(link.document, link.tracker);
      }
    }
    const tracker = table === "project" && params.length === 1 && typeof first === "string" &&
      trackers.has(first) && sql.endsWith('where "project"."id" = ?');
    const reference = table === "event" && first === "ob" && second === "reference_version" &&
      typeof doc === "string" && typeof owner === "string" && documents.get(doc) === owner && type === "reference" &&
      sql.startsWith('select (select count(*) from "event" where ("event"."item_id" = "item"."id"') &&
      sql.endsWith('from "item" where ("item"."id" = ? and "item"."project_id" = ? and "item"."type" = ?)');
    const scopeHistory = table === "event" && first === "jasper" && second === "scope.changed" && params.length > 2 &&
      params.slice(2).every(id => typeof id === "string" && store.sqlite?.query(
        "select 1 from planning_detail d join initiative i on i.key = d.initiative where d.item_id = ? and i.workspace = 'test' and d.kind = 'scope'",
      ).get(id));
    if (!hasLive && (hasTest || scopeHistory || tracker || reference)) {
      if (reference) counts.references++;
      if (tracker) counts.trackers++;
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

  const pending = new Set<Promise<unknown>>();
  const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 255, websocket: handler.websocket,
    async fetch(req, srv) {
      const path = new URL(req.url).pathname;
      if (path === countersPath) {
        // Include in-flight loader work in the assertion before resetting.
        await Promise.allSettled(pending);
        if (req.method === "POST") current = emptyCounters();
        if (req.method === "POST" && new URL(req.url).search === "?calibrate") {
          // Exercise the write detector without changing a record or running a job.
          const jobs = store.t.scheduledJob;
          await request.run(observation(), async () => {
            await store.q.update(jobs).set({ name: "unused" }).where(eq(jobs.name, "missing-fixture-job"));
          });
        }
        return Response.json(current);
      }
      if (path === "/api/realtime") {
        current.sockets++;
        return handler.fetch(req, srv);
      }
      if (path.startsWith("/_serverFn/")) current.functions++;
      if (req.method === "POST") current.posts++;
      const response = request.run(observation(), () => handler.fetch(req, srv));
      pending.add(response);
      try { return await response; }
      finally { pending.delete(response); }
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
