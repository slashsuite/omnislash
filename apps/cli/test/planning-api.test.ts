import { expect, test } from "bun:test";
import type { ApiTransport } from "../src/api/client.ts";
import { createObApi } from "../src/api/server.ts";
import { sqliteStoreFor } from "../src/db/store.ts";
import { freshDb, freshDbPath, registerTestProject, runCli } from "./helpers.ts";

test("plan commands use the admin API and stay out of list --open", async () => {
  const db = freshDb();
  try {
    const store = sqliteStoreFor(db);
    await registerTestProject(store, { name: "intake", kind: "home" });
    const token = "test-token";
    const api = createObApi({
      store: async () => store,
      token: () => ({ token, path: "/unused", reason: null, message: null }),
    });
    const transport: ApiTransport = async req => {
      const res = await api(new Request(req.url, {
        method: req.method,
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        ...(req.body === undefined ? {} : { body: req.body }),
      }));
      return { status: res.status, body: await res.text() };
    };
    const clientDb = freshDbPath();
    const run = (...args: string[]) => runCli(clientDb, [...args, "--json"], {
      api: { base: "https://ob.example.test", token, transport },
    });
    async function ok(...args: string[]) {
      const result = await run(...args);
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      return JSON.parse(result.out);
    }
    const base = ["--initiative", "PRJ-14", "--release", "R1", "--project", "intake"];
    const q = await ok("plan", "add", "question", "Intake", ...base, "--owner", "PM", "--due", "2027-02-20");
    expect(q.key).toBe("Q1");
    expect((await run("plan", "set", "PRJ-14:Q1", "--title", "changed")).err).toContain("item id");
    for (const args of [["close", q.id], ["start", q.id], ["state", q.id, "closed"], ["rm", q.id]]) {
      expect((await run(...args)).err).toContain("ob plan");
    }
    expect(await ok("plan", "list", "--initiative", "PRJ-14")).toEqual([q]);
    expect(await ok("plan", "show", "PRJ-14:Q1")).toEqual(q);
    expect(await ok("plan", "set", q.id, "--clear", "owner", "--clear", "due", "--no-blocking")).toMatchObject({ owner: null, due: null, blocking: 0 });
    expect((await run("plan", "set", q.id, "--key", "Q3")).code).not.toBe(0);
    expect((await run("plan", "resolve", q.id)).code).not.toBe(0);
    expect((await ok("plan", "resolve", q.id, "--resolution", "excluded")).status).toBe("closed");
    expect(await ok("plan", "list", "--initiative", "PRJ-14", "--open")).toEqual([]);
    expect((await ok("plan", "reopen", q.id)).status).toBe("open");
    expect((await ok("plan", "add", "scope", "WhatsApp", ...base, "--out")).scope_state).toBe("out");
    expect((await run("add", "Bare", "--type", "planning", "--project", "intake")).err).toContain("ob plan add");
    const bare = await api(new Request("https://ob.example.test/api/ob/items", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ title: "Bare", type: "planning", project: "intake" }),
    }));
    expect(bare.status).toBe(400);
    expect(await bare.text()).toContain("ob plan add");
    await ok("add", "Build intake", "--project", "intake");
    expect(await ok("list", "--open")).toMatchObject([{ title: "Build intake" }]);
  } finally {
    db.close();
  }
});
