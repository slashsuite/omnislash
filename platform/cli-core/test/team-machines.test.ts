// A team names the machines its role runs may open on (`ob t3 team edit --machines`). On any other machine a start or an
// adopt is refused naming both, and a delivery opens no run and leaves the message unread. A team with none runs anywhere.
//
// The CLI cases run twice: locally against a throwaway SQLite store through `runCli`, and over the API, where the CLI's
// own requests go through `createObApi` on a real Postgres store (a local cluster, no network, no live database). They
// match against this machine's own `os.hostname()`; the direct cases inject the host through the backend.
import { afterEach, describe, expect, test } from "bun:test";
import { hostname } from "node:os";
import { freshDbPath, runCli, type CliResult } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { worktreeRepoOf } from "../../../apps/cli/src/t3/dispatch.ts";
import type { T3Thread } from "../../../apps/cli/src/t3/client.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import { adoptRoleRun, startRoleRun, storeRoleBackend, type RoleBackend } from "../../../apps/cli/src/commands/role.ts";
import { storeInboxBackend } from "../../../apps/cli/src/commands/inbox.ts";
import { deliverToRole, renderDelivery } from "../../../apps/cli/src/role-deliver.ts";
import { sendRoleMessage, type RoleMessage } from "../../../apps/cli/src/inbox.ts";
import { parseMachineList, teamAllowsMachine } from "../../../apps/cli/src/team.ts";
import type { RoleRun } from "../../../apps/cli/src/role-run.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";

/** The checkout a role run opens in: the cwd's repo, as `ob role start` resolves it. */
const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const HOST = hostname();

let fake: FakeT3Install | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});

function t3(): FakeT3Install {
  fake = installFakeT3([REPO]);
  return fake;
}

function liveThread(id: string): T3Thread {
  return {
    threadId: id,
    projectId: "proj-0",
    title: "New thread",
    status: "idle",
    worktreePath: null,
    branch: null,
    settled: false,
    archived: false,
    model: "claude-opus-5-5",
    providerInstanceId: "claudeAgent",
    activeRunId: null,
    latestRunId: null,
  };
}

interface Harness {
  run(args: string[]): Promise<CliResult>;
  store: Store;
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = { run: (args) => runCli(dbPath, args), store: sqliteStoreFor(db) };
  expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
  return h;
}

const BASE = "https://ob.example.test";
const TOKEN = "test-token-do-not-log";

async function withApi(fn: (h: Harness) => Promise<void>): Promise<void> {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const obApi = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
  });
  const transport: ApiTransport = async (req) => {
    const res = await obApi(
      new Request(req.url.replace(BASE, "http://api-host.local"), {
        method: req.method,
        headers: req.headers,
        ...(req.body === undefined ? {} : { body: req.body }),
      }),
    );
    return { status: res.status, body: await res.text() };
  };
  const deps = { api: { base: BASE, token: TOKEN, transport } };
  const h: Harness = { run: (args) => runCli(freshDbPath(), args, deps), store };
  try {
    expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
    await fn(h);
  } finally {
    await store.close?.();
  }
}

async function runs(store: Store): Promise<RoleRun[]> {
  const t = store.t.roleRun;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleRun[];
}

async function messages(store: Store): Promise<RoleMessage[]> {
  const t = store.t.roleMessage;
  return (await store.q.select().from(t).orderBy(t.id)) as RoleMessage[];
}

async function setMachines(h: Harness, value: string): Promise<void> {
  const res = await h.run(["t3", "team", "edit", "t", "--machines", value]);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
}

const REFUSAL = `team t runs only on nowhere-box, other-box; this machine is ${HOST}`;

const CASES: Array<[string, (h: Harness) => Promise<void>]> = [
  [
    "--machines stores the list, show and list print it, and '' clears it back to any (an empty list column)",
    async (h) => {
      expect((await h.run(["t3", "team", "show", "t"])).out).toContain("machines:  any");
      await setMachines(h, " omarchy , ,Jacobuss-MacBook-Air.local ");
      const show = await h.run(["t3", "team", "show", "t"]);
      expect(show.out).toContain("machines:  omarchy,Jacobuss-MacBook-Air.local");
      expect(JSON.parse((await h.run(["t3", "team", "show", "t", "--json"])).out).machines).toEqual(["omarchy", "Jacobuss-MacBook-Air.local"]);
      expect((await h.run(["t3", "team", "list"])).out.trim().split("\t").at(-1)).toBe("omarchy,Jacobuss-MacBook-Air.local");
      await setMachines(h, "");
      expect((await h.run(["t3", "team", "show", "t"])).out).toContain("machines:  any");
      expect(JSON.parse((await h.run(["t3", "team", "show", "t", "--json"])).out).machines).toEqual([]);
      await setMachines(h, "a");
      await setMachines(h, " , ");
      expect((await h.run(["t3", "team", "list"])).out.replace(/\n$/, "").split("\t").at(-1)).toBe("");
    },
  ],
  [
    "role start on a machine the team does not run on exits 1 naming the machines and the host, and opens no run",
    async (h) => {
      const f = t3();
      await setMachines(h, "nowhere-box,other-box");
      const res = await h.run(["role", "start", "t", "architect"]);
      expect(res.code).toBe(1);
      expect(res.err).toContain(REFUSAL);
      expect(f.launches).toHaveLength(0);
      expect(await runs(h.store)).toEqual([]);
    },
  ],
  [
    "t3 sentinel --thread on a machine the team does not run on is refused and adopts nothing",
    async (h) => {
      const f = t3();
      f.threads.push(liveThread("live-1"));
      await setMachines(h, "nowhere-box,other-box");
      const res = await h.run(["t3", "sentinel", "t", "--thread", "live-1"]);
      expect(res.code).toBe(1);
      expect(res.err).toContain(REFUSAL);
      expect(f.renamed).toHaveLength(0);
      expect(f.pinned).toHaveLength(0);
      expect(await runs(h.store)).toEqual([]);
    },
  ],
  [
    "role start on a listed machine opens the run, whatever its case and domain suffix",
    async (h) => {
      const f = t3();
      await setMachines(h, `nowhere-box,${HOST.split(".")[0]!.toUpperCase()}.local`);
      const res = await h.run(["role", "start", "t", "architect"]);
      expect(res.err).toBe("");
      expect(res.code).toBe(0);
      expect(f.launches).toHaveLength(1);
      expect((await runs(h.store)).map((r) => r.thread_id)).toEqual(["t3-1"]);
    },
  ],
  [
    "send on a machine the team does not run on stores the message unread, starts nothing and names the machines",
    async (h) => {
      const f = t3();
      await setMachines(h, "nowhere-box,other-box");
      const res = await h.run(["send", "t", "architect", "x"]);
      expect(res.code).toBe(0);
      expect(res.out).toContain("t architect: message #1 stored; team t runs only on nowhere-box, other-box; message stored");
      expect(f.launches).toHaveLength(0);
      expect(f.sends).toHaveLength(0);
      expect((await messages(h.store))[0]).toMatchObject({ read_at: null, read_by: null });
      expect(await runs(h.store)).toEqual([]);
    },
  ],
];

describe("team machines, locally", () => {
  for (const [name, body] of CASES) test(name, async () => body(await local()));
});

describe("team machines, over the API", () => {
  for (const [name, body] of CASES) test(name, () => withApi(body), 60_000);
});

describe("an injected host", () => {
  async function seeded(machines: string): Promise<{ h: Harness; backend: (host: string) => RoleBackend }> {
    const h = await local();
    if (machines) await setMachines(h, machines);
    return { h, backend: (host) => ({ ...storeRoleBackend(h.store), host: () => host }) };
  }

  test("startRoleRun refuses a host not listed, naming both, and opens nothing", async () => {
    const f = t3();
    const { h, backend } = await seeded("omarchy");
    await expect(startRoleRun(backend("Jacobuss-MacBook-Air.local"), "t", "architect", f.seam)).rejects.toThrow(
      "team t runs only on omarchy; this machine is Jacobuss-MacBook-Air.local",
    );
    expect(f.launches).toHaveLength(0);
    expect(await runs(h.store)).toEqual([]);
  });

  test("adoptRoleRun refuses a host not listed and adopts nothing", async () => {
    const f = t3();
    f.threads.push(liveThread("live-1"));
    const { h, backend } = await seeded("omarchy");
    await expect(adoptRoleRun(backend("macbook-air"), "t", "muse", "live-1", f.seam)).rejects.toThrow("team t runs only on omarchy; this machine is macbook-air");
    expect(f.renamed).toHaveLength(0);
    expect(await runs(h.store)).toEqual([]);
  });

  test("startRoleRun opens the run on a listed host, and on any host when the team names none", async () => {
    const f = t3();
    const listed = await seeded("omarchy,macbook-air");
    expect((await startRoleRun(listed.backend("OMARCHY.lan"), "t", "architect", f.seam)).created).toBe(true);
    const any = await seeded("");
    expect((await startRoleRun(any.backend("anything"), "t", "architect", f.seam)).created).toBe(true);
  });

  test("deliverToRole returns other-machine, opens no run and leaves the message unread", async () => {
    const f = t3();
    const { h, backend } = await seeded("omarchy");
    await sendRoleMessage(h.store, { team: "t", role: "sentinel", from: "owner", kind: "message", body: "x" });
    const d = await deliverToRole(backend("macbook-air"), storeInboxBackend(h.store), async () => f.seam, "t", "sentinel");
    expect(d).toEqual({ kind: "other-machine", team: "t", host: "macbook-air", machines: ["omarchy"] });
    expect(renderDelivery(d)).toBe("team t runs only on omarchy; message stored");
    expect(f.launches).toHaveLength(0);
    expect(f.sends).toHaveLength(0);
    expect((await messages(h.store))[0]).toMatchObject({ read_at: null, read_by: null });
    expect(await runs(h.store)).toEqual([]);
    // The allowed machine's delivery then takes it.
    expect((await deliverToRole(backend("omarchy"), storeInboxBackend(h.store), async () => f.seam, "t", "sentinel")).kind).toBe("started");
    expect((await messages(h.store))[0]!.read_by).toBe("role-run-1");
  });
});

describe("teamAllowsMachine", () => {
  test("matches across case and a domain suffix on either side", () => {
    expect(teamAllowsMachine(["Jacobuss-MacBook-Air"], "Jacobuss-MacBook-Air.local")).toBe(true);
    expect(teamAllowsMachine(["jacobuss-macbook-air"], "Jacobuss-MacBook-Air.local")).toBe(true);
    expect(teamAllowsMachine(["Jacobuss-MacBook-Air.local"], "jacobuss-macbook-air")).toBe(true);
    expect(teamAllowsMachine(["omarchy.home.arpa"], "OMARCHY")).toBe(true);
  });

  test("refuses a different name, and a prefix of one", () => {
    expect(teamAllowsMachine(["omarchy"], "Jacobuss-MacBook-Air.local")).toBe(false);
    expect(teamAllowsMachine(["omarchy"], "omarchy2")).toBe(false);
    expect(teamAllowsMachine(["omarchy2"], "omarchy")).toBe(false);
  });

  test("allows any machine when the list is empty", () => {
    expect(teamAllowsMachine([], "anything")).toBe(true);
  });

  test("parseMachineList trims, drops empty items and keeps the names as given", () => {
    expect(parseMachineList(" Omarchy , ,Air.local ")).toEqual(["Omarchy", "Air.local"]);
    expect(parseMachineList("")).toEqual([]);
    expect(parseMachineList(" , ")).toEqual([]);
  });
});
