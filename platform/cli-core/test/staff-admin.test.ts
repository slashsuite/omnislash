import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX, OB_API_SCOPABLE_FAMILIES } from "../../../apps/cli/src/api/contract.ts";
import { sha256Hex } from "../../../apps/cli/src/api/scoped-tokens.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { eq } from "drizzle-orm";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createInitiative, openRelease } from "../../../apps/cli/src/releases.ts";
import { domainDirectory } from "../../../apps/cli/src/staff-admin.ts";
import { key } from "../../../apps/cli/test/staff-story.ts";

test("employment requires the exact configured domain", async () => {
  expect(await domainDirectory("").employment("a@example.com")).toBe("unknown");
  const d = domainDirectory("EXAMPLE.com");
  expect(await d.employment(" A@Example.com ")).toBe("active");
  for (const email of ["a@example.com.evil.test", "a@sub.example.com", "aexample.com"])
    expect(await d.employment(email)).toBe("unknown");
});

for (const remote of [false, true]) {
  test(
    `staff administration via ${remote ? "admin API" : "local CLI"}`,
    async () => {
      const path = freshDbPath();
      const db = openDb(path);
      const store = sqliteStoreFor(db);
      const token = "admin-test-token";
      const base = "https://ob.example.test";
      const api = createObApi({
        store: async () => store,
        token: () => ({ token, path: "/unused", reason: null, message: null }),
        scopedTokens: () => ({
          path: "/unused",
          message: null,
          entries: [
            {
              user: "reader",
              projects: ["alpha"],
              families: [...OB_API_SCOPABLE_FAMILIES],
              sha256: sha256Hex("restricted"),
            },
          ],
        }),
      });
      const transport: ApiTransport = async (req) => {
        const res = await api(
          new Request(req.url.replace(base, "http://api-host.local"), {
            method: req.method,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            ...(req.body === undefined ? {} : { body: req.body }),
          }),
        );
        return { status: res.status, body: await res.text() };
      };
      const deps = remote ? { api: { base, token, transport } } : {};
      const cli = (...args: string[]) => runCli(path, args, deps);
      async function run(...args: string[]) {
        const result = await cli("staff", ...args);
        if (result.code) throw new Error(result.err + result.out);
        return result.out.trim();
      }
      const ceo = "ceo@example.com",
        sponsor = "sponsor@example.com",
        owner = "owner@example.com";
      const pm = "pm@example.com",
        io = "io@example.com",
        deputy = "deputy@example.com";
      const release = ["--release", key + "/R1"];
      const resolve = async (decision: string, ...extra: string[]) =>
        JSON.parse(await run("resolve", deputy, ...release, "--decision", decision, "--json", ...extra));
      try {
        expect(await run("resolve", ceo, "--json")).toBe("null");
        await expect(run("bootstrap-ceo", ceo)).rejects.toThrow("active employment");
        expect((await cli("config", "set", "jasper_signin_domain", "example.com")).code).toBe(0);
        expect(await run("bootstrap-ceo", ceo)).toBe("ceo " + ceo);
        await expect(run("bootstrap-ceo", ceo)).rejects.toThrow("only once");
        await run("role", "set", "pm", pm, "--by", ceo);
        await run("role", "set", "io", io, "--by", ceo);
        await createInitiative(store, { key, title: "Payroll", business: "Finance" });
        await openRelease(store, key);
        await run("assign", key, "sponsor", sponsor, "--by", ceo);
        await expect(run("assign", key, "sponsor", sponsor, "--by", pm)).rejects.toThrow("Only the ceo");
        await run("assign", key, "business_owner", owner, "--by", sponsor);
        await run("assign", key, "pm", pm, "--by", sponsor);
        const grant = [
          "grant",
          "deputy",
          deputy,
          "--by",
          owner,
          ...release,
          "--role",
          "business_owner",
          "--until",
          "2099-01-01T00:00:00Z",
          "--decision",
        ];
        const { id } = JSON.parse(await run(...grant, "agree_baseline", "--json"));
        expect(await resolve("agree_baseline")).toMatchObject({
          roles: ["business_owner", "project_deputy"],
          accountable: owner,
          deputy: { grantId: id, holder: owner },
        });
        expect((await resolve("freeze")).roles).toEqual([]);
        expect((await resolve("agree_baseline", "--made-by", deputy)).roles).toEqual([]);
        await expect(run(...grant, "sign_popia_item")).rejects.toThrow("cannot delegate");
        expect(await run("list")).toContain(`#${id} deputy ${deputy}`);
        await run("revoke", String(id), "--reason", "returned", "--by", owner);
        expect((await resolve("agree_baseline")).roles).toEqual([]);
        await expect(run("role", "end", "io", io, "--by", pm)).rejects.toThrow("Only the CEO");
        await run("role", "end", "io", io, "--by", ceo);
        await expect(run("unassign", key, "pm", "--by", pm)).rejects.toThrow("Only the sponsor");
        await run("unassign", key, "pm", "--by", sponsor);
        expect(JSON.parse(await run("resolve", pm, ...release, "--json"))).toMatchObject({
          companyRoles: ["pm"],
          roles: [],
        });
        expect(JSON.parse(await run("list", "--json"))).toMatchObject({
          roles: [{ role: "ceo" }, { role: "pm" }],
          projectRoles: [{ role: "sponsor" }, { role: "business_owner" }],
          grants: [],
        });
        expect(
          await store.q.select().from(store.t.event).where(eq(store.t.event.type, "staff.grant_revoked")),
        ).toHaveLength(1);
        await expect(run("list", "--by", ceo)).rejects.toThrow("does not take");
        if (remote) {
          const request = (path: string, auth: string, body?: object) =>
            api(
              new Request(`http://api-host.local${OB_API_PREFIX}/staff${path}`, {
                headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
                ...(body && { method: "POST", body: JSON.stringify(body) }),
              }),
            );
          expect((await request("", "restricted")).status).toBe(403);
          expect((await request("/grants", "restricted", {})).status).toBe(403);
          expect((await request("/resolve", token)).status).toBe(400);
          expect(
            (await request("/grants", token, { by: owner, grantee: deputy, kind: "deputy", decisions: [1] }))
              .status,
          ).toBe(400);
          expect((await request("/grants/1.2/revoke", token, { by: owner, reason: "returned" })).status).toBe(400);
        }
      } finally {
        db.close();
      }
    },
    spawnBudget(4),
  );
}
