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
import { setConfig } from "../../../apps/cli/src/config.ts";
import { inMemoryMasterKey, setSecret } from "../../../apps/cli/src/secrets.ts";
import {
  directoryStatus,
  staffDirectoryFor,
  domainDirectory,
  staffAdmin,
} from "../../../apps/cli/src/staff-admin.ts";
import { key } from "../../../apps/cli/test/staff-story.ts";

test("employment requires the exact configured domain", async () => {
  expect(await domainDirectory("").employment("a@example.com")).toBe("unknown");
  const d = domainDirectory("EXAMPLE.com");
  expect(await d.employment(" A@Example.com ")).toBe("active");
  for (const email of ["a@example.com.evil.test", "a@sub.example.com", "aexample.com"])
    expect(await d.employment(email)).toBe("unknown");
});

const off =
  "Workspace directory reader off: no jasper-directory-key secret. Employment comes from the sign-in domain.";

test("the stored key switches an existing directory on and configuration failures never restore domain access", async () => {
  const db = openDb(freshDbPath());
  try {
    const store = sqliteStoreFor(db);
    const masterKey = inMemoryMasterKey();
    let requests = 0;
    const fetch = (async (_url) => {
      requests++;
      return Response.json(
        requests === 1 ? { access_token: "token", expires_in: 3600 } : { suspended: true },
      );
    }) as typeof globalThis.fetch;
    const deps = { masterKey, fetch };
    const directory = staffDirectoryFor(store, deps);
    const email = "a@example.com";
    await setConfig(store, "jasper_signin_domain", "example.com");
    const missing = {
      get(): never {
        throw new Error("missing");
      },
    };
    expect(await directoryStatus(store, { masterKey: missing })).toEqual({
      reader: "domain",
      state: "off",
      detail: off,
    });
    expect(await directory.employment(email)).toBe(await domainDirectory("example.com").employment(email));
    expect(requests).toBe(0);
    const save = (value: string) => setSecret(store, "jasper-directory-key", value, masterKey.get());
    async function checkError(reason: string, master = masterKey) {
      const options = { masterKey: master, fetch };
      expect(await directoryStatus(store, options)).toEqual({
        reader: "workspace",
        state: "error",
        detail: `Workspace directory reader on but not usable: ${reason}. Every employment check answers unknown.`,
      });
      expect(await staffDirectoryFor(store, options).employment(email)).toBe("unknown");
    }
    await save("not json");
    await checkError("jasper_directory_subject is not set");
    await setConfig(store, "jasper_directory_subject", "admin@example.com");
    await checkError("the master key is not available", missing);
    await checkError("jasper-directory-key cannot be decrypted with this master key", inMemoryMasterKey(Buffer.alloc(32, 8)));
    await checkError("jasper-directory-key is not a service account key");
    await save("{}");
    await checkError("jasper-directory-key is not a service account key");
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pem = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    await save(
      JSON.stringify({
        client_email: "staff@example.com",
        private_key: `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,
      }),
    );
    const on = {
      reader: "workspace",
      state: "on",
      detail: "Workspace directory reader on, acting as admin@example.com.",
    } as const;
    expect(await directoryStatus(store, deps)).toEqual(on);
    expect((await staffAdmin(store, deps).list()).directory).toEqual(on);
    expect(requests).toBe(0);
    expect(await directory.employment(email)).toBe("suspended");
    expect(requests).toBe(2);
  } finally {
    db.close();
  }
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
        const configure = ["config", "set", "jasper_signin_domain", "example.com"];
        if (remote) expect((await cli(...configure)).err).toContain("on the host");
        expect((await runCli(path, configure)).code).toBe(0);
        expect(await run("bootstrap-ceo", ceo)).toBe("ceo " + ceo);
        await expect(run("bootstrap-ceo", ceo)).rejects.toThrow("only once");
        await run("role", "set", "pm", pm, "--by", ceo);
        await run("role", "set", "io", io, "--by", ceo);
        await createInitiative(store, { key, title: "Payroll", business: "Finance" });
        await openRelease(store, key);
        await expect(run("assign", key, "pm", pm, "--by", pm)).rejects.toThrow("sponsor or the ceo");
        await run("assign", key, "pm", pm, "--by", ceo);
        await run("unassign", key, "pm", "--by", ceo);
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
        const list = await run("list");
        expect(list.split("\n")[0]).toBe("directory: " + off);
        expect(list).toContain(`#${id} deputy ${deputy}`);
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
          directory: { reader: "domain", state: "off" },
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
