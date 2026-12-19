import { expect, test } from "bun:test";
import type { ApiTransport } from "../src/api/client.ts";
import { sha256Hex } from "../src/api/scoped-tokens.ts";
import { createObApi } from "../src/api/server.ts";
import { asStore } from "../src/db/store.ts";
import { releaseRegister } from "../src/releases.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";
import { checkRegister, seedRegister } from "./release-story.ts";

test("SQLite release register on 20 May, lifecycle and concurrent allocation", async () => {
  const store = asStore(freshDb());
  try {
    await checkRegister(store);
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
  const transport: ApiTransport = async (req) => {
    const res = await serve(new Request(req.url, { method: req.method, headers: req.headers }));
    return { status: res.status, body: await res.text() };
  };
  const list = (args: string[], bearer = token) => runCli(freshDbPath(), ["release", "list", ...args], {
    api: { base: "http://api-host.local", token: bearer, transport },
  });
  try {
    await seedRegister(store);
    const json = await list(["--json"]);
    expect(json.err).toBe("");
    expect(JSON.parse(json.out)).toEqual(await releaseRegister(store));
    const text = await list(["--stage", "7", "--status", "active", "--limit", "1"]);
    expect(text.out).toContain("PRJ-14/R1  7 Live and review  active  Bonds");
    expect(text.out).toContain("showing 1 of 2");
    for (const args of [["--status", "unknown"], ["--stage", "8"], ["--limit", "0"]]) {
      expect((await list(args)).code).not.toBe(0);
    }
    const refused = await list(["--json"], scoped);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("releases");
  } finally {
    await store.close();
  }
});
