import { getTags } from "../src/items.ts";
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
    expect((await run("plan", "list", "--initiative", "PRJ-14", "--owner", "PM")).err).toContain("--owner");
    expect((await run("plan", "set", "PRJ-14:Q1", "--title", "changed")).err).toContain("item id");
    expect(await ok("plan", "list", "--initiative", "PRJ-14")).toEqual([q]);
    expect(await ok("plan", "show", "PRJ-14:Q1")).toEqual(q);
    expect(q.revision).toBe(1);
    const tagged = await runCli(db.filename, ["tag", q.id, "review", "--repo", "intake"]);
    expect(tagged.err).toContain("ob plan set");
    expect(await getTags(store, q.id)).toEqual([]);
    expect((await runCli(db.filename, ["tag", q.id, "review"])).code).toBe(0);
    expect(await getTags(store, q.id)).toEqual(["review"]);
    for (const action of ["set", "resolve", "reopen"]) {
      expect((await run("plan", action, q.id)).err).toContain("requires --expect");
    }
    expect((await run("edit", q.id, "--title", "new")).err).toContain("ob plan set");
    expect((await run("note", q.id, "new")).err).toContain("ob log comment");
    expect((await run("log", "comment", "review", "--item", q.id)).code).toBe(0);
    expect(await ok("plan", "show", q.id)).toEqual(q);
    expect(await ok("plan", "set", q.id, "--expect", "1", "--clear", "owner", "--clear", "due", "--no-blocking")).toMatchObject({ owner: null, due: null, blocking: 0 });
    expect((await ok("plan", "resolve", q.id, "--expect", "2", "--resolution", "excluded")).status).toBe("closed");
    expect(await ok("plan", "list", "--initiative", "PRJ-14", "--open")).toEqual([]);
    const reopened = await ok("plan", "reopen", q.id, "--expect", "3");
    expect(reopened).toMatchObject({ status: "open", revision: 4 });
    for (const action of ["set", "resolve", "reopen"]) {
      expect((await run("plan", action, q.id, "--expect", "1")).err).toContain("changed since you read it");
    }
    expect(await ok("plan", "show", q.id)).toEqual(reopened);
    expect((await ok("plan", "add", "scope", "WhatsApp", ...base, "--out")).scope_state).toBe("out");
    expect((await run("add", "Bare", "--type", "planning")).err).toContain("ob plan add");
    const unknown = await api(new Request("https://ob.example.test/api/ob/plans/x/foo", {
      method: "POST", headers: { authorization: "Bearer " + token },
    }));
    expect(unknown.status).toBe(404);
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
