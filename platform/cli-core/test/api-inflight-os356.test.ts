// `ob inflight` over the API: a scoped token sees only its granted projects' builders and leases, because
// GET /spinoffs, GET /leases and GET /projects are already cut to them; the admin token sees every project.
// A real Postgres store behind the real API handler, reached through the CLI's own client over an in-process
// transport: no network.
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { createItem, getItem } from "../../../apps/cli/src/items.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { enqueueSpinoff, type SpinoffRow } from "../../cli-coord/src/commands/spinoff.ts";
import { acquireLease } from "../../cli-coord/src/lease.ts";
import { builderIdOf } from "../../cli-coord/src/clean-repo.ts";
import type { Inflight } from "../../cli-coord/src/inflight.ts";
import { freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const BASE = "http://api-host.local";
const alice = scopedUser("alice");

async function seed(store: Store): Promise<{ al: string; be: string }> {
  for (const [id, key] of [["alpha", "AL"], ["beta", "BE"]] as const) {
    await store.q.update(store.t.project).set({ key }).where(eq(store.t.project.id, id));
  }
  const ref = async (projectId: string) => (await getItem(store, await createItem(store, { type: "task", title: "t", projectId })))!.ref!;
  const al = await ref("alpha");
  const be = await ref("beta");
  const rowOf = (r: unknown) => ((r as { row?: SpinoffRow }).row ?? (r as SpinoffRow));
  const a = rowOf(await enqueueSpinoff(store, { ticketRef: al, repo: "alpha", branch: "al-1", mode: "agent", brief: "b", dispatchedBy: "alice", dispatcherThreadId: "thread-a" }));
  const b = rowOf(await enqueueSpinoff(store, { ticketRef: be, repo: "beta", branch: "be-1", mode: "agent", brief: "b", dispatchedBy: "bob", dispatcherThreadId: "thread-b" }));
  await acquireLease(store, `ticket:${al}`, builderIdOf(a), 3600);
  await acquireLease(store, "repo:alpha", builderIdOf(a), 3600);
  await acquireLease(store, `ticket:${be}`, builderIdOf(b), 3600);
  await acquireLease(store, "repo:beta", builderIdOf(b), 3600);
  return { al, be };
}

function over(api: (req: Request) => Promise<Response>, token: string) {
  const transport: ApiTransport = async (req) => {
    const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
    return { status: res.status, body: await res.text() };
  };
  return { api: { base: BASE, token, transport } };
}

async function inflight(api: (req: Request) => Promise<Response>, token: string, args: string[] = []) {
  return runCli(freshDbPath(), ["inflight", "--json", ...args], over(api, token));
}

describe("ob inflight over the API", () => {
  test(
    "a scoped token sees only its project's rows and leases; the admin token sees both",
    async () => {
      await withScopedApi([alice.entry], async ({ store, api }) => {
        const { al, be } = await seed(store);
        const scoped = await inflight(api, alice.bearer);
        expect(scoped.code, scoped.err).toBe(0);
        const v = JSON.parse(scoped.out) as Inflight;
        expect(v.rows.map((r) => r.ticket)).toEqual([al]);
        expect(v.rows[0]).toMatchObject({ project: "AL", user: "alice", thread: "thread-a" });
        expect(typeof v.rows[0]!.age_s).toBe("number");
        expect(v.leases.map((l) => l.resource).sort()).toEqual(["repo:alpha", `ticket:${al}`].sort());
        for (const l of v.leases) expect(l).toMatchObject({ project: "AL", user: "alice", thread: "thread-a" });

        const all = JSON.parse((await inflight(api, ADMIN_TOKEN)).out) as Inflight;
        expect(all.rows.map((r) => r.ticket).sort()).toEqual([al, be].sort());
        expect(all.leases.map((l) => l.resource).sort()).toEqual(["repo:alpha", "repo:beta", `ticket:${al}`, `ticket:${be}`].sort());

        const narrowed = JSON.parse((await inflight(api, ADMIN_TOKEN, ["--project", "beta"])).out) as Inflight;
        expect(narrowed.rows.map((r) => r.ticket)).toEqual([be]);
        expect(narrowed.leases.every((l) => l.project === "BE")).toBe(true);

        // Beta is not among the scoped token's projects, so it is unknown to it.
        const refused = await inflight(api, alice.bearer, ["--project", "beta"]);
        expect(refused.code).toBe(2);
        expect(refused.err).toContain("no project 'beta'");
      });
    },
    BUDGET,
  );
});
