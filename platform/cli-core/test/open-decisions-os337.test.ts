// OS-337: `ob list --open` leaves out decided decisions (accepted, superseded): they are records, not work.
// `--decisions` widens --open to show them again. A draft decision is still open and still listed.
//
// The local half runs `ob list` on a throwaway SQLite store. The API half sends the CLI's own request through
// `createObApi` on a leased local Postgres (no network, no live database), so the `decisions` query param is
// proven end to end: client handler -> querystring -> server parse -> queryItems.
import { describe, expect, test } from "bun:test";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { renderCommandHelp } from "../../../apps/cli/src/cli.ts";

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

type Run = (args: string[]) => Promise<{ code: number; out: string; err: string }>;

interface Seeded {
  task: string;
  draft: string;
  accepted: string;
  superseded: string;
}

async function seed(store: Store): Promise<Seeded> {
  const task = await createItem(store, { type: "task", title: "real work" });
  const draft = await createItem(store, { type: "decision", title: "still deciding" });
  const accepted = await createItem(store, { type: "decision", title: "decided", status: "accepted" });
  const superseded = await createItem(store, { type: "decision", title: "replaced", status: "superseded" });
  return { task, draft, accepted, superseded };
}

async function ids(run: Run, args: string[]): Promise<string[]> {
  const r = await run([...args, "--json"]);
  expect(r.code).toBe(0);
  return (JSON.parse(r.out) as Array<{ id: string }>).map((i) => i.id).sort((a, b) => Number(a) - Number(b));
}

/** The four answers every engine and transport must give. */
async function expectOpenList(run: Run, s: Seeded): Promise<void> {
  // Default: the task and the draft decision; the decided ones are records, not open work.
  expect(await ids(run, ["list", "--open"])).toEqual([s.task, s.draft]);
  // --decisions widens --open to show the decided ones again.
  expect(await ids(run, ["list", "--open", "--decisions"])).toEqual([s.task, s.draft, s.accepted, s.superseded]);
  // Without --open every status is listed already, so --decisions changes nothing.
  const all = [s.task, s.draft, s.accepted, s.superseded];
  expect(await ids(run, ["list"])).toEqual(all);
  expect(await ids(run, ["list", "--decisions"])).toEqual(all);
}

describe("OS-337, local", () => {
  test("ob list --open leaves out accepted and superseded decisions; --decisions shows them", async () => {
    const dbPath = freshDbPath();
    const previousCreate = process.env.OMNISLASH_DB_CREATE;
    process.env.OMNISLASH_DB_CREATE = "1";
    let seeded: Seeded;
    const store = await openStore({ kind: "sqlite", path: dbPath, create: true });
    try {
      seeded = await seed(store);
    } finally {
      await store.close();
      if (previousCreate === undefined) delete process.env.OMNISLASH_DB_CREATE;
      else process.env.OMNISLASH_DB_CREATE = previousCreate;
    }
    await expectOpenList((args) => runCli(dbPath, args), seeded);
  }, 30_000);

  test("the help says --decisions only widens --open", () => {
    const help = renderCommandHelp("list");
    expect(help).toContain("--decisions");
    expect(help).toContain("without --open every status is listed already");
  });
});

describe("OS-337 over the API", () => {
  test("the client sends decisions=true and the server honours it, on Postgres", async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
    const obApi = createObApi({
      store: async () => store,
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
    });
    const calls: ApiRequest[] = [];
    const transport: ApiTransport = async (req) => {
      calls.push(req);
      const res = await obApi(
        new Request(req.url.replace(BASE, "http://api-host.local"), {
          method: req.method,
          headers: req.headers,
          ...(req.body === undefined ? {} : { body: req.body }),
        }),
      );
      return { status: res.status, body: await res.text() };
    };
    try {
      const seeded = await seed(store);
      await expectOpenList((args) => runCli(freshDbPath(), args, { api: { base: BASE, token: TOKEN, transport } }), seeded);
      const urls = calls.map((c) => new URL(c.url));
      // The plain --open request carries no decisions param; the widened one carries decisions=true.
      expect(urls[0]!.searchParams.get("open")).toBe("true");
      expect(urls[0]!.searchParams.has("decisions")).toBe(false);
      expect(urls[1]!.searchParams.get("open")).toBe("true");
      expect(urls[1]!.searchParams.get("decisions")).toBe("true");
    } finally {
      await store.close();
      await lease.release();
    }
  }, 60_000);
});
