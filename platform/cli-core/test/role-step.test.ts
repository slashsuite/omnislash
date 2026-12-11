// `ob role next <team> <role>`: a role's planned next steps, stored, listed and closed through the CLI twice: locally
// against a throwaway SQLite store, and over the API, where the CLI's requests go through `createObApi` on a real
// Postgres store (a local cluster, no network). The step line and the wake message are tested pure.
import { describe, expect, test } from "bun:test";
import { freshDbPath, runCli, type CliResult } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { markRoleRun } from "../../../apps/cli/src/role-run.ts";
import { markRoleStepSent, openRoleSteps, stepLine, stepWakeKey, stepWakeMessage, type RoleStep } from "../../../apps/cli/src/role-step.ts";

interface Harness {
  run(args: string[]): Promise<CliResult>;
  store: Store;
}

/** Teams `t` and `u`. */
async function seed(h: Harness): Promise<void> {
  expect((await h.run(["t3", "team", "add", "t"])).code).toBe(0);
  expect((await h.run(["t3", "team", "add", "u"])).code).toBe(0);
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const db = openDb(dbPath, { create: true });
  const h: Harness = { run: (args) => runCli(dbPath, args), store: sqliteStoreFor(db) };
  await seed(h);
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
    await seed(h);
    await fn(h);
  } finally {
    await store.close?.();
  }
}

async function ok(h: Harness, args: string[]): Promise<string> {
  const res = await h.run(args);
  expect(res.err).toBe("");
  expect(res.code).toBe(0);
  return res.out.trim();
}

const CASES: Array<[string, (h: Harness) => Promise<void>]> = [
  [
    "add stores a step with its ticket and the role's open run; list shows the open ones oldest first",
    async (h) => {
      expect(await ok(h, ["role", "next", "t", "architect"])).toBe("t architect: no open steps");
      const { run } = await markRoleRun(h.store, { team: "t", role: "architect", t3Host: "http://t3.test" });
      const added = await ok(h, ["role", "next", "t", "architect", "add", "  check the deploy  ", "--ticket", "APP-12"]);
      expect(added).toBe("t architect: step 1 stored; the brief lists it and the tick sends it until it is closed");
      const second = Number(await ok(h, ["role", "next", "t", "architect", "add", "write the release note", "-q"]));
      expect(second).toBe(2);
      expect(await ok(h, ["role", "next", "t", "architect"])).toBe("#1 check the deploy [APP-12]\n#2 write the release note");
      const json = JSON.parse(await ok(h, ["role", "next", "t", "architect", "--json"])) as { steps: RoleStep[] };
      expect(json.steps.map((s) => [s.id, s.body, s.ticket_ref, s.written_by_run, s.sent_runs])).toEqual([
        [1, "check the deploy", "APP-12", run.id, []],
        [2, "write the release note", null, run.id, []],
      ]);
      // Another role's list is its own.
      expect(await ok(h, ["role", "next", "t", "sentinel"])).toBe("t sentinel: no open steps");
    },
  ],
  [
    "a step with no open run has no writer; a step for an unbound muse exits 1; an empty, multi-line or 301 character body is refused with exit 2",
    async (h) => {
      await ok(h, ["role", "next", "t", "sentinel", "add", "draft the idea"]);
      expect((await openRoleSteps(h.store, "t", "sentinel"))[0]!.written_by_run).toBeNull();
      for (const body of ["   ", "one\ntwo", "x".repeat(301)]) {
        const res = await h.run(["role", "next", "t", "sentinel", "add", body]);
        expect(res.code).toBe(2);
      }
      expect(await openRoleSteps(h.store, "t", "sentinel")).toHaveLength(1);
      expect((await h.run(["role", "next", "t", "sentinel", "add", "x".repeat(300)])).code).toBe(0);
      // The tick could never send a step to a muse with no thread bound, so it is refused, and nothing is stored.
      const muse = await h.run(["role", "next", "t", "muse", "add", "draft the idea"]);
      expect(muse.code).toBe(1);
      expect(muse.err).toContain("team 't' has no muse bound");
      expect(await openRoleSteps(h.store, "t", "muse")).toEqual([]);
    },
  ],
  [
    "done and drop close a step; a drop needs --note; another role's or team's step, or a closed one, exits 1",
    async (h) => {
      await ok(h, ["role", "next", "t", "architect", "add", "one"]);
      await ok(h, ["role", "next", "t", "architect", "add", "two"]);
      expect(await ok(h, ["role", "next", "t", "architect", "done", "1", "--note", "deployed"])).toBe("t architect: step 1 done");
      const bare = await h.run(["role", "next", "t", "architect", "drop", "2"]);
      expect(bare.code).toBe(2);
      expect(bare.err).toContain("--note");
      const other = await h.run(["role", "next", "t", "sentinel", "done", "2"]);
      expect(other.code).toBe(1);
      expect(other.err).toContain("t sentinel has no step 2");
      const team = await h.run(["role", "next", "u", "architect", "done", "2"]);
      expect(team.code).toBe(1);
      expect(team.err).toContain("u architect has no step 2");
      const again = await h.run(["role", "next", "t", "architect", "done", "1"]);
      expect(again.code).toBe(1);
      expect(again.err).toContain("step 1 is already closed");
      expect(await ok(h, ["role", "next", "t", "architect", "drop", "2", "--note", "no longer needed"])).toBe("t architect: step 2 dropped");
      expect(await ok(h, ["role", "next", "t", "architect"])).toBe("t architect: no open steps");
    },
  ],
  [
    "an unknown team, an unknown action or a bad id is refused",
    async (h) => {
      expect((await h.run(["role", "next", "nope", "architect"])).code).not.toBe(0);
      expect((await h.run(["role", "next", "t", "architect", "finish", "1"])).code).toBe(2);
      expect((await h.run(["role", "next", "t", "architect", "done", "x"])).code).toBe(2);
    },
  ],
  [
    "a step is marked sent to at most two runs, once each",
    async (h) => {
      await ok(h, ["role", "next", "t", "architect", "add", "one"]);
      await markRoleStepSent(h.store, "t", "architect", 1, 4);
      await markRoleStepSent(h.store, "t", "architect", 1, 4);
      await markRoleStepSent(h.store, "t", "architect", 1, 5);
      const step = await markRoleStepSent(h.store, "t", "architect", 1, 6);
      expect(step.sent_runs).toEqual([4, 5]);
      expect(await ok(h, ["role", "next", "t", "architect"])).toBe("#1 one (sent to runs 4, 5; sent twice, not done)");
    },
  ],
];

describe("ob role next, locally (SQLite)", () => {
  for (const [name, fn] of CASES) test(name, async () => fn(await local()));
});

describe("ob role next, over the API (Postgres)", () => {
  for (const [name, fn] of CASES) test(name, async () => withApi(fn), 60_000);
});

describe("the step line and the wake message", () => {
  const step: RoleStep = {
    id: 3,
    team: "t",
    role: "sentinel",
    body: "watch the merge order",
    ticket_ref: "APP-12",
    written_by_run: null,
    created_at: "2026-11-19T00:00:00.000Z",
    sent_runs: [],
    closed_at: null,
    close_reason: null,
    close_note: null,
  };

  test("the line names the id, the body, the ticket and the runs", () => {
    expect(stepLine(step)).toBe("#3 watch the merge order [APP-12]");
    expect(stepLine({ ...step, ticket_ref: null, sent_runs: [7] })).toBe("#3 watch the merge order (sent to runs 7)");
  });

  test("the key sorts the ids and names the run, or none with the send counts", () => {
    expect(stepWakeKey("t", "sentinel", [{ id: 9, sent_runs: [] }, { id: 3, sent_runs: [] }], 4)).toBe("role-step:t:sentinel:3,9:4");
    expect(stepWakeKey("t", "sentinel", [{ id: 3, sent_runs: [] }], null)).toBe("role-step:t:sentinel:3:none@0");
    expect(stepWakeKey("t", "sentinel", [{ id: 9, sent_runs: [] }, { id: 3, sent_runs: [1] }], null)).toBe("role-step:t:sentinel:3,9:none@1,0");
  });

  test("the message lists each step and says how to close it", () => {
    const text = stepWakeMessage("t", "sentinel", [step]);
    expect(text).toContain("- #3 watch the merge order [APP-12]");
    expect(text).toContain("ob role next t sentinel done <id>");
    expect(text).toContain('ob role next t sentinel drop <id> --note "<why>"');
  });
});
