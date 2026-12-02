// OS-11: a shared project's secrets over the API. A token reaches them with the `env` family plus the project:
// inside its grant it sets, reads, rotates and removes; outside, the project is the unknown-project 404; without
// `env`, 403. Every read and change is an audit event naming who did it and never the value. Real Postgres, an
// in-memory master key and an injected clock, so the 24-hour window of a retired version is crossed without sleeping.
import { describe, expect, test } from "bun:test";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { eventsBetweenFor, parsePayload } from "../../../apps/cli/src/events.ts";
import { inMemoryMasterKey } from "../../../apps/cli/src/secrets.ts";
import { OB_API_SCOPABLE_FAMILIES } from "../../../apps/cli/src/api/contract.ts";
import { sha256Hex, type ScopedTokenEntry } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, withScopedApi, type Answer, type Call } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-12-01T09:00:00.000Z");
const VALUE = "sk-live-alpha-0123456789";
const NEXT_VALUE = "sk-live-alpha-rotated-9876543210";

function user(name: string, projects: string[], families: readonly string[] = OB_API_SCOPABLE_FAMILIES): { bearer: string; entry: ScopedTokenEntry } {
  const bearer = `${name}-scoped-token-0123456789abcdef0123456789ab`;
  return { bearer, entry: { user: name, sha256: sha256Hex(bearer), projects, families: [...families] } };
}

const alice = user("alice", ["alpha"]);
const bob = user("bob", ["beta"]);
const noEnv = user("nina", ["alpha"], OB_API_SCOPABLE_FAMILIES.filter((f) => f !== "env"));

/** The server seams: an in-memory master key and a clock the test moves. */
function seams(): { deps: Parameters<typeof withScopedApi>[2]; advance: (ms: number) => void } {
  let now = START;
  return {
    deps: { secrets: { masterKey: inMemoryMasterKey() }, projectSecrets: { now: () => now } },
    advance: (ms) => {
      now += ms;
    },
  };
}

function ok(res: Answer, what: string): any {
  expect(res.status, `${what}: ${res.text}`).toBe(200);
  return res.body;
}

const secrets = (p: string) => `/projects/${p}/secrets`;
const post = (call: Call, token: string, path: string, body: unknown) => call(path, { token, method: "POST", body });

/** The ticket's walk: set, read, the list, bob's 404, the no-env 403, the audit events. Run on both server kinds. */
async function scenario(teamServer: boolean): Promise<void> {
  const { deps } = seams();
  await withScopedApi(
    [alice.entry, bob.entry, noEnv.entry],
    async ({ store, call }) => {
      if (teamServer) await setConfig(store, "team_server", "true");

      const set = ok(await post(call, alice.bearer, `${secrets("alpha")}/set`, { name: "STRIPE_KEY", value: VALUE }), "alice sets");
      expect(set).toMatchObject({ project: "alpha", name: "STRIPE_KEY", version: 1 });
      expect(JSON.stringify(set)).not.toContain(VALUE);

      const read = ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY" }), "alice reads");
      expect(read).toMatchObject({ project: "alpha", name: "STRIPE_KEY", version: 1, value: VALUE, retired_at: null });

      const list = await call(secrets("alpha"), { token: alice.bearer });
      const listed = ok(list, "alice lists");
      expect(listed.secrets).toEqual([{ name: "STRIPE_KEY", version: 1, created_by: "alice", created_at: "2026-12-01T09:00:00.000Z" }]);
      expect(list.text).not.toContain(VALUE);

      for (const [method, path, body] of [
        ["GET", secrets("alpha"), undefined],
        ["POST", `${secrets("alpha")}/read`, { name: "STRIPE_KEY" }],
        ["POST", `${secrets("alpha")}/rotate`, { name: "STRIPE_KEY", value: "bob-was-here" }],
        ["POST", `${secrets("alpha")}/remove`, { name: "STRIPE_KEY" }],
      ] as const) {
        const res = await call(path, { token: bob.bearer, method, body });
        expect(res.status, `bob ${method} ${path}: ${res.text}`).toBe(404);
        expect(res.body.error.message).toBe("no project 'alpha'");
      }

      const forbidden = await post(call, noEnv.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY" });
      expect(forbidden.status, forbidden.text).toBe(403);
      expect((await call(secrets("alpha"), { token: noEnv.bearer })).status).toBe(403);

      // bob's refused rotate changed nothing, and only alice's one read was recorded.
      expect(ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY" }), "alice re-reads").value).toBe(VALUE);
      const reads = await eventsBetweenFor(store, { type: "project_secret.read" });
      expect(reads.map((e) => e.actor)).toEqual(["alice", "alice"]);
      for (const e of reads) {
        expect(parsePayload(e)).toEqual({ project: "alpha", name: "STRIPE_KEY", version: 1, reader: "alice" });
        expect(e.payload).not.toContain(VALUE);
      }
      expect((await eventsBetweenFor(store, { type: "project_secret.read", actor: "bob" })).length).toBe(0);
      const sets = await eventsBetweenFor(store, { type: "project_secret.set" });
      expect(sets.map((e) => [e.actor, parsePayload(e)])).toEqual([["alice", { project: "alpha", name: "STRIPE_KEY", version: 1, reader: "alice" }]]);

      if (teamServer) {
        const personal = await call("/secrets", { token: ADMIN_TOKEN });
        expect(personal.status).toBe(404);
        expect(personal.body.error.message).toBe("personal route, not served on a team server");
      }
      // The personal store never sees a project secret.
      if (!teamServer) expect(ok(await call("/secrets", { token: ADMIN_TOKEN }), "admin GET /secrets").secrets).toEqual([]);
    },
    deps,
  );
}

describe("project secrets (OS-11)", () => {
  test("alice sets and reads on alpha; bob gets 404; no env is 403; the list holds no value; reads are audited", () => scenario(false), BUDGET);
  test("the same on a team server, where /secrets stays refused", () => scenario(true), BUDGET);

  test(
    "two users reading the same secret on a project both hold are two events, each naming its reader",
    async () => {
      const both = user("bob", ["alpha", "beta"]);
      const { deps } = seams();
      await withScopedApi(
        [alice.entry, both.entry],
        async ({ store, call }) => {
          ok(await post(call, alice.bearer, `${secrets("alpha")}/set`, { name: "DB_URL", value: VALUE }), "set");
          ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "DB_URL" }), "alice reads");
          ok(await post(call, both.bearer, `${secrets("alpha")}/read`, { name: "DB_URL" }), "bob reads");
          const reads = await eventsBetweenFor(store, { type: "project_secret.read" });
          expect(reads.map((e) => [e.actor, parsePayload(e)])).toEqual([
            ["alice", { project: "alpha", name: "DB_URL", version: 1, reader: "alice" }],
            ["bob", { project: "alpha", name: "DB_URL", version: 1, reader: "bob" }],
          ]);
          expect((await eventsBetweenFor(store, { type: "project_secret.read", actor: "bob" })).length).toBe(1);
        },
        deps,
      );
    },
    BUDGET,
  );

  test(
    "rotate: the current read is the new value, the old version reads for 24 hours and then is gone",
    async () => {
      const { deps, advance } = seams();
      await withScopedApi(
        [alice.entry],
        async ({ store, call }) => {
          ok(await post(call, alice.bearer, `${secrets("alpha")}/set`, { name: "STRIPE_KEY", value: VALUE }), "set");
          advance(HOUR);
          const rotated = ok(await post(call, alice.bearer, `${secrets("alpha")}/rotate`, { name: "STRIPE_KEY", value: NEXT_VALUE }), "rotate");
          expect(rotated).toMatchObject({ name: "STRIPE_KEY", version: 2, retired_version: 1 });
          expect(JSON.stringify(rotated)).not.toContain(NEXT_VALUE);

          expect(ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY" }), "current")).toMatchObject({ version: 2, value: NEXT_VALUE, retired_at: null });
          const old = ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY", version: 1 }), "old");
          expect(old).toMatchObject({ version: 1, value: VALUE, retired_at: "2026-12-01T10:00:00.000Z" });
          expect(ok(await call(secrets("alpha"), { token: alice.bearer }), "list").secrets).toEqual([
            { name: "STRIPE_KEY", version: 2, created_by: "alice", created_at: "2026-12-01T10:00:00.000Z" },
          ]);

          advance(25 * HOUR);
          const gone = await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY", version: 1 });
          expect(gone.status, gone.text).toBe(404);
          expect(ok(await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "STRIPE_KEY" }), "still current").value).toBe(NEXT_VALUE);

          // The next rotate prunes the version retired over 24 hours ago, and keeps the one it just retired.
          ok(await post(call, alice.bearer, `${secrets("alpha")}/rotate`, { name: "STRIPE_KEY", value: "third" }), "rotate again");
          const t = store.t.projectSecret;
          const versions = ((await store.q.select({ version: t.version }).from(t)) as Array<{ version: number }>).map((r) => r.version).sort((a, b) => a - b);
          expect(versions).toEqual([2, 3]);
          const rotates = await eventsBetweenFor(store, { type: "project_secret.rotate", actor: "alice" });
          expect(rotates.map((e) => parsePayload(e))).toEqual([
            { project: "alpha", name: "STRIPE_KEY", version: 2, reader: "alice" },
            { project: "alpha", name: "STRIPE_KEY", version: 3, reader: "alice" },
          ]);
        },
        deps,
      );
    },
    BUDGET,
  );

  test(
    "set on an existing name is 409; rotate, remove and read of a missing name are 404; remove takes every version",
    async () => {
      const { deps } = seams();
      await withScopedApi(
        [alice.entry],
        async ({ store, call }) => {
          ok(await post(call, alice.bearer, `${secrets("alpha")}/set`, { name: "K", value: VALUE }), "set");
          const again = await post(call, alice.bearer, `${secrets("alpha")}/set`, { name: "K", value: "other" });
          expect(again.status, again.text).toBe(409);
          expect(again.body.error.message).toContain("rotate it");
          expect(again.text).not.toContain("other");

          for (const op of ["rotate", "remove"]) {
            const res = await post(call, alice.bearer, `${secrets("alpha")}/${op}`, op === "rotate" ? { name: "MISSING", value: "v" } : { name: "MISSING" });
            expect(res.status, `${op}: ${res.text}`).toBe(404);
          }
          expect((await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "MISSING" })).status).toBe(404);

          ok(await post(call, alice.bearer, `${secrets("alpha")}/rotate`, { name: "K", value: "v2" }), "rotate");
          expect(ok(await post(call, alice.bearer, `${secrets("alpha")}/remove`, { name: "K" }), "remove")).toMatchObject({ removed: 2 });
          expect((await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "K", version: 1 })).status).toBe(404);
          expect(ok(await call(secrets("alpha"), { token: alice.bearer }), "list").secrets).toEqual([]);
          const removes = await eventsBetweenFor(store, { type: "project_secret.remove" });
          expect(removes.map((e) => [e.actor, parsePayload(e)])).toEqual([["alice", { project: "alpha", name: "K", version: null, reader: "alice" }]]);

          // A version that is not a positive integer is a 400 naming the field.
          const badVersion = await post(call, alice.bearer, `${secrets("alpha")}/read`, { name: "K", version: "1" });
          expect(badVersion.status).toBe(400);
        },
        deps,
      );
    },
    BUDGET,
  );

  test(
    "the admin token reaches every project's secrets; a rename keeps them and a project removal takes them",
    async () => {
      const { deps } = seams();
      await withScopedApi(
        [alice.entry],
        async ({ store, call }) => {
          ok(await post(call, ADMIN_TOKEN, `${secrets("beta")}/set`, { name: "K", value: VALUE }), "admin sets on beta");
          expect(ok(await call(secrets("beta"), { token: ADMIN_TOKEN }), "list").secrets[0].created_by).toBe("admin");

          ok(await post(call, ADMIN_TOKEN, "/projects/beta/rename", { name: "gamma" }), "rename");
          expect(ok(await post(call, ADMIN_TOKEN, `${secrets("gamma")}/read`, { name: "K" }), "read after rename").value).toBe(VALUE);

          const removed = await call("/projects/gamma?force=true", { token: ADMIN_TOKEN, method: "DELETE" });
          expect(removed.status, removed.text).toBe(200);
          const t = store.t.projectSecret;
          expect(((await store.q.select({ name: t.name }).from(t)) as unknown[]).length).toBe(0);
          expect((await call(secrets("gamma"), { token: ADMIN_TOKEN })).status).toBe(404);
        },
        deps,
      );
    },
    BUDGET,
  );
});
