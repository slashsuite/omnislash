import { expect, test } from "bun:test";
import type { ApiTransport } from "../src/api/client.ts";
import { sha256Hex } from "../src/api/scoped-tokens.ts";
import { createObApi } from "../src/api/server.ts";
import { openDb } from "../src/db.ts";
import { asStore, type Store } from "../src/db/store.ts";
import { createInitiative, openRelease, releaseRegister } from "../src/releases.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";
import { checkWorkspaces, checkRegister, seedRegister } from "./release-story.ts";

test("SQLite release register on 20 May, lifecycle and concurrent allocation", async () => {
  const store = asStore(freshDb());
  try {
    await checkRegister(store);
  } finally {
    await store.close();
  }
});

test("SQLite keeps initiative keys and register counts separate by workspace", async () => {
  const store = asStore(freshDb());
  try {
    await checkWorkspaces(store);
  } finally {
    await store.close();
  }
});

test("release list reads the admin register through the API and refuses scoped tokens", async () => {
  const store = asStore(freshDb());
  const token = "admin-token-that-is-long-enough-000";
  const scoped = "scoped-token-that-is-long-enough-000";
  const serve = createObApi({
    store: async () => store,
    token: () => ({ token, path: "/nowhere", reason: null, message: null }),
    scopedTokens: () => ({ entries: [{ user: "reader", sha256: sha256Hex(scoped), projects: ["alpha"], families: ["items"] }], path: "/nowhere", message: null }),
  });
  let httpStatus = 0;
  const transport: ApiTransport = async (req) => {
    const res = await serve(new Request(req.url, { method: req.method, headers: req.headers }));
    httpStatus = res.status;
    return { status: res.status, body: await res.text() };
  };
  const list = (args: string[], bearer = token) => runCli(freshDbPath(), ["release", "list", ...args], {
    api: { base: "http://api-host.local", token: bearer, transport },
  });
  try {
    await seedRegister(store);
    const show = (bearer: string) => runCli(freshDbPath(), ["release", "show", "PRJ-1/R1", "--json"], {
      api: { base: "http://api-host.local", token: bearer, transport },
    });
    expect(JSON.parse((await show(token)).out)).toMatchObject({ id: "PRJ-1/R1", stage: 1 });
    expect((await show(scoped)).code).not.toBe(0);
    expect(httpStatus).toBe(403);
    const json = await list(["--json"]);
    expect(json.err).toBe("");
    expect(JSON.parse(json.out)).toEqual(await releaseRegister(store));
    const text = await list(["--stage", "7", "--status", "active", "--limit", "1"]);
    expect(text.out).toContain("PRJ-14/R1  7 Live and review  active  Bonds");
    expect(text.out).toContain("showing 1 of 2");
    for (const args of [["--status", "unknown"], ["--stage", "8"], ["--limit", "0"]]) {
      expect((await list(args)).code).not.toBe(0);
      expect(httpStatus).toBe(400);
    }
    const refused = await list(["--json"], scoped);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("releases");
  } finally {
    await store.close();
  }
});

test("the same initiative number cannot be claimed under a different spelling", async () => {
  const store = asStore(freshDb());
  try {
    const input = { title: "Transfer", business: "Bonds" };
    await createInitiative(store, { ...input, key: "PRJ-014" });
    await expect(createInitiative(store, { ...input, key: "PRJ-14" })).rejects.toThrow("PRJ-14: sequence already belongs to PRJ-014");
  } finally {
    await store.close();
  }
});

test("a unique violation retries the whole allocation transaction at most three times", async () => {
  const store = asStore(freshDb());
  try {
    let attempts = 0;
    let conflicts = 1;
    const racing: Store = {
      ...store,
      txn: (what, body) => store.txn(what, async (tx) => {
        attempts++;
        const result = await body(tx);
        if (attempts <= conflicts) throw Object.assign(new Error("concurrent allocation"), { code: "23505" });
        return result;
      }),
    };
    const initiative = await createInitiative(racing, { title: "Next", business: "Bonds" });
    expect(initiative.key).toBe("PRJ-1");
    expect(attempts).toBe(2);
    attempts = 0;
    conflicts = 3;
    await expect(openRelease(racing, initiative.key)).rejects.toThrow("allocation kept racing");
    expect(attempts).toBe(3);
    expect((await openRelease(store, initiative.key)).id).toBe("PRJ-1/R1");
  } finally {
    await store.close();
  }
});

test("release list shows only Live releases from a local database", async () => {
  const path = freshDbPath();
  const store = asStore(openDb(path));
  try {
    for (const workspace of ["live", "test"] as const) {
      const { key } = await createInitiative(store, { title: "Transfer", business: "Bonds", workspace });
      await openRelease(store, key);
    }
  } finally {
    await store.close();
  }
  const result = await runCli(path, ["release", "list", "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ total: 1, rows: [{ id: "PRJ-1/R1" }] });
  expect(result.out).not.toContain("TEST-1/R1");
});
