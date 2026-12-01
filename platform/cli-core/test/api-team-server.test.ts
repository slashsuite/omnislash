// A server with the team_server setting on refuses the owner's personal routes (secrets, creds, Google,
// WhatsApp, Slack) to every caller, the admin token and the unauthenticated Google browser paths included, with
// the local-only routes' 404 shape. Off by default: a personal install serves them as it always has.
import { describe, expect, test } from "bun:test";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { OB_API_PERSONAL_FAMILIES, OB_API_ROUTES } from "../../../apps/cli/src/api/contract.ts";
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
