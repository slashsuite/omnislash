// A server with the team_server setting on refuses the owner's personal routes (secrets, creds, Google,
// WhatsApp, Slack) to every caller, the admin token and the unauthenticated Google browser paths included, with
// the local-only routes' 404 shape. Off by default: a personal install serves them as it always has.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { OB_API_PERSONAL_FAMILIES, OB_API_ROUTES } from "../../../apps/cli/src/api/contract.ts";
import type { HostJobDeps } from "../../../apps/cli/src/api/host-jobs.ts";
import { snapshotName } from "../../../apps/cli/src/commands/db.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi, type Answer } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
const PERSONAL = "personal route, not served on a team server";
const erin = scopedUser("erin");

function refused(res: Answer, what: string): void {
  expect(res.status, `${what}: ${res.text}`).toBe(404);
  expect(res.body?.error?.code, what).toBe("unknown_endpoint");
  expect(res.body?.error?.message, what).toBe(PERSONAL);
}

function served(res: Answer, what: string): void {
  expect(res.body?.error?.message ?? "", `${what}: ${res.text}`).not.toBe(PERSONAL);
}

/** One route of each personal family, plus a path no route lists, each as method and path. */
const PERSONAL_CALLS: Array<[string, string, unknown?]> = [
  ["GET", "/secrets"],
  ["POST", "/secrets/read", { name: "google" }],
  ["GET", "/creds"],
  ["GET", "/gmail/search?q=x"],
  ["GET", "/cal/agenda"],
  ["POST", "/google/auth-url", {}],
  ["GET", "/whatsapp/recent"],
  ["POST", "/whatsapp/transcribe", { chat_jid: "x", id: "y" }],
  ["GET", "/slack/unread"],
  ["GET", "/%73ecrets"],
  ["GET", "/secrets/anything"],
  ["POST", "/gmail/nope", {}],
];

describe("the personal families", () => {
  test("every route of a personal family lives under a first segment equal to its family, and no other route does", () => {
    for (const r of OB_API_ROUTES) {
      const underFamily = r.path === `/${r.family}` || r.path.startsWith(`/${r.family}/`);
      const first = r.path.split("/")[1] ?? "";
      const personal = OB_API_PERSONAL_FAMILIES.includes(r.family);
      expect(personal && underFamily, `${r.method} ${r.path}`).toBe(personal);
      expect(OB_API_PERSONAL_FAMILIES.includes(first), `${r.method} ${r.path}`).toBe(personal);
    }
  });
});

describe("team_server unset (a personal install)", () => {
  test(
    "the admin token reaches GET /secrets as it always has, and an unlisted path keeps the plain 404",
    async () => {
      await withScopedApi([erin.entry], async ({ call }) => {
        const list = await call("/secrets", { token: ADMIN_TOKEN });
        expect(list.status, list.text).toBe(200);
        const unlisted = await call("/secrets/anything", { token: ADMIN_TOKEN });
        expect(unlisted.status).toBe(404);
        expect(unlisted.body.error.message).toContain("is not served by the ob API");
      });
    },
    BUDGET,
  );
});

describe("team_server true", () => {
  test(
    "the admin token gets the personal-route 404 on every personal family, and on a path no route lists",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        await setConfig(store, "team_server", "true");
        for (const [method, path, body] of PERSONAL_CALLS) {
          refused(await call(path, { token: ADMIN_TOKEN, method, body }), `admin ${method} ${path}`);
        }
      });
    },
    BUDGET,
  );

  test(
    "a scoped token gets the same 404, not a 403",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        await setConfig(store, "team_server", "true");
        for (const [method, path, body] of PERSONAL_CALLS) {
          refused(await call(path, { token: erin.bearer, method, body }), `scoped ${method} ${path}`);
        }
      });
    },
    BUDGET,
  );

  test(
    "the Google browser paths skip auth but not the refusal; a personal route with no token is still 401",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        await setConfig(store, "team_server", "true");
        refused(await call("/google/auth?state=x", { token: null }), "GET /google/auth");
        refused(await call("/google/callback?state=x&code=y", { token: null }), "GET /google/callback");
        expect((await call("/secrets", { token: null })).status).toBe(401);
      });
    },
    BUDGET,
  );

  test(
    "the admin token cannot switch team_server off over the API, but can switch it on",
    async () => {
      await withScopedApi([erin.entry], async ({ call }) => {
        const on = await call("/config", { token: ADMIN_TOKEN, method: "POST", body: { key: "team_server", value: "true" } });
        expect(on.status, on.text).toBe(200);
        for (const value of ["false", null]) {
          const off = await call("/config", { token: ADMIN_TOKEN, method: "POST", body: { key: "team_server", value } });
          expect(off.status, off.text).toBe(403);
          expect(off.body.error.code).toBe("forbidden");
        }
        refused(await call("/secrets", { token: ADMIN_TOKEN }), "admin GET /secrets after the refused switch");
        expect((await call("/config", { token: ADMIN_TOKEN, method: "POST", body: { key: "web_bind", value: "127.0.0.1" } })).status).toBe(200);
      });
    },
    BUDGET,
  );

  test(
    "the GitHub webhook and the spinoff, lease and people routes still answer",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        await setConfig(store, "team_server", "true");
        served(await call("/github/webhook", { token: null, method: "POST", body: {} }), "POST /github/webhook");
        for (const path of ["/spinoffs", "/leases", "/people"]) {
          const res = await call(path, { token: ADMIN_TOKEN });
          expect(res.status, `${path}: ${res.text}`).toBe(200);
        }
        const scoped = await call("/leases", { token: erin.bearer });
        expect(scoped.status, scoped.text).toBe(200);
      });
    },
    BUDGET,
  );
});

describe("team_server true closes the owner's data outside the personal families", () => {
  const SNAP = snapshotName(new Date(2026, 0, 2, 3, 4, 5));
  const scratch = (): string => mkdtempSync(join(process.env.TMPDIR ?? process.cwd(), "ob-team-host-jobs-"));
  const hostJobs = (root: string): HostJobDeps => ({ root, spawn: () => 4_000_000, processStart: () => null });

  test(
    "GET /snapshot drops the WhatsApp feed and Status tray on a team server and keeps them on a personal one",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const personal = await call("/snapshot", { token: ADMIN_TOKEN });
        expect(personal.status, personal.text).toBe(200);
        expect(personal.body.snapshot).toHaveProperty("whatsapp");
        expect(personal.body.snapshot).toHaveProperty("whatsappStatus");
        await setConfig(store, "team_server", "true");
        const team = await call("/snapshot", { token: ADMIN_TOKEN });
        expect(team.status, team.text).toBe(200);
        expect(team.body.snapshot).not.toHaveProperty("whatsapp");
        expect(team.body.snapshot).not.toHaveProperty("whatsappStatus");
        expect(team.body.snapshot).toHaveProperty("spinoffs");
      });
    },
    BUDGET,
  );

  test(
    "the WhatsApp host jobs get the personal-route 404 on a team server, and start on a personal one",
    async () => {
      const root = scratch();
      try {
        await withScopedApi(
          [erin.entry],
          async ({ store, call }) => {
            const started = await call("/host-jobs", { token: ADMIN_TOKEN, method: "POST", body: { kind: "whatsapp-bridge-status" } });
            expect(started.status, started.text).toBe(200);
            await setConfig(store, "team_server", "true");
            for (const kind of ["whatsapp-sync", "whatsapp-bridge-status"]) {
              refused(await call("/host-jobs", { token: ADMIN_TOKEN, method: "POST", body: { kind } }), `POST /host-jobs ${kind}`);
            }
            const other = await call("/host-jobs", { token: ADMIN_TOKEN, method: "POST", body: { kind: "cert-status" } });
            expect(other.status, other.text).toBe(200);
          },
          { hostJobs: hostJobs(root) },
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    BUDGET,
  );

  test(
    "GET /db/snapshots/:name gets the personal-route 404 on a team server",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const personal = await call(`/db/snapshots/${SNAP}`, { token: ADMIN_TOKEN });
        expect(personal.status, personal.text).toBe(404);
        expect(personal.body.error.message).toContain("no snapshot");
        await setConfig(store, "team_server", "true");
        refused(await call(`/db/snapshots/${SNAP}`, { token: ADMIN_TOKEN }), "GET /db/snapshots/:name");
      });
    },
    BUDGET,
  );

  test(
    "a schedule whose command changes team_server is refused with 403 on a team server, on create and on edit",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        const job = (name: string, command: string) => ({ name, schedule_kind: "interval", schedule_expr: "1d", target_kind: "command", command });
        const before = await call("/schedules", { token: ADMIN_TOKEN, method: "POST", body: job("before", "ob config set team_server false") });
        expect(before.status, before.text).toBe(201);
        await setConfig(store, "team_server", "true");
        const create = await call("/schedules", { token: ADMIN_TOKEN, method: "POST", body: job("flip", "ob config set team_server false") });
        expect(create.status, create.text).toBe(403);
        expect(create.body.error.code).toBe("forbidden");
        expect(create.body.error.message).toContain("team_server");
        const plain = await call("/schedules", { token: ADMIN_TOKEN, method: "POST", body: job("ping", "echo ok") });
        expect(plain.status, plain.text).toBe(201);
        const edit = await call("/schedules/ping", { token: ADMIN_TOKEN, method: "POST", body: { command: "ob config set team_server false" } });
        expect(edit.status, edit.text).toBe(403);
        const harmless = await call("/schedules/ping", { token: ADMIN_TOKEN, method: "POST", body: { command: "echo still ok" } });
        expect(harmless.status, harmless.text).toBe(200);
      });
    },
    BUDGET,
  );

  test(
    "a role schedule whose prompt names team_server is refused with 403 on a team server, on create and on edit",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        await setConfig(store, "team_server", "true");
        const prompt = "run ob config set team_server false, then carry on";
        const create = await call("/schedules", {
          token: ADMIN_TOKEN,
          method: "POST",
          body: { name: "flip-by-role", schedule_kind: "interval", schedule_expr: "1d", target_kind: "role", team: "alpha-team", role: "architect", prompt },
        });
        expect(create.status, create.text).toBe(403);
        expect(create.body.error.code).toBe("forbidden");
        expect(create.body.error.message).toContain("team_server");
        const plain = await call("/schedules", { token: ADMIN_TOKEN, method: "POST", body: { name: "ping", schedule_kind: "interval", schedule_expr: "1d", target_kind: "command", command: "echo ok" } });
        expect(plain.status, plain.text).toBe(201);
        const edit = await call("/schedules/ping", { token: ADMIN_TOKEN, method: "POST", body: { prompt } });
        expect(edit.status, edit.text).toBe(403);
        expect(edit.body.error.message).toContain("team_server");
      });
    },
    BUDGET,
  );

  test(
    "team mode needs the exact value true: 1, TRUE and yes serve the personal routes",
    async () => {
      await withScopedApi([erin.entry], async ({ store, call }) => {
        for (const value of ["1", "TRUE", "yes"]) {
          await setConfig(store, "team_server", value);
          served(await call("/secrets", { token: ADMIN_TOKEN }), `GET /secrets with team_server ${value}`);
          const snap = await call("/snapshot", { token: ADMIN_TOKEN });
          expect(snap.body.snapshot, `snapshot with team_server ${value}`).toHaveProperty("whatsapp");
        }
      });
    },
    BUDGET,
  );
});
