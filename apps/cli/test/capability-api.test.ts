import { expect, test } from "bun:test";
import type { ApiTransport } from "../src/api/client.ts";
import { createObApi } from "../src/api/server.ts";
import { sqliteStoreFor } from "../src/db/store.ts";
import { testId } from "./held-input-story.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";
import { absent, stamps } from "./jasper-write-story.ts";

function adminApi(s: ReturnType<typeof sqliteStoreFor>) {
  const token = "test-token";
  const base = "https://ob.example.test";
  const api = createObApi({
    store: async () => s,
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
  return { base, token, transport };
}

for (const actor of ["admin", "human"]) {
  test(`Capability writes screen input and stamp ${actor} separately from --by`, async () => {
    const db = freshDb();
    try {
      const s = sqliteStoreFor(db);
      const remote = actor === "admin" ? adminApi(s) : undefined;
      const path = remote ? freshDbPath() : db.filename;
      const run = (...args: string[]) => runCli(path, ["capability", ...args, "--by", "PM"],
        remote ? { api: remote } : {});
      const refused = await run("add", "scan", testId());
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain("Looks like an ID number");
      const held = await run("add", "scan", "1234567890");
      expect(held.code).not.toBe(0);
      expect(held.err).toContain("hold ");
      expect(await s.q.select().from(s.t.capability)).toEqual([]);
      const ok = async (...args: string[]) => {
        const result = await run(...args);
        expect(result.err).toBe("");
        expect(result.code).toBe(0);
      };
      await ok("add", "scan", "Scan");
      await ok("set", "scan", "--name", "Document scan");
      for (const project of ["PRJ-14", "PRJ-9"]) {
        const args = ["scan", "--initiative", project, "--release", "R1"];
        await ok("need", ...args);
        await ok("confirm", ...args, "--stage", "scoping");
      }
      await ok("propose", "scan", "--initiative", "PRJ-21");
      expect(await stamps(s, actor)).toEqual(["add", "set", "needs", "confirm", "needs", "confirm", "propose"].map(a => "capability." + a));
      if (remote) {
        const post = (name: string) => remote.transport({
          method: "POST", url: remote.base + "/api/ob/capabilities", headers: {},
          body: JSON.stringify({ key: "other", by: "PM", name, extra: testId() }),
        });
        expect((await post(testId())).status).toBe(400);
        expect((await post("1234567890")).status).toBe(409);
        expect((await post("Clean")).status).toBe(201);
        expect(JSON.stringify(await s.q.select().from(s.t.capability))).not.toContain(testId());
      }
      await absent(s, testId());
    } finally {
      db.close();
    }
  });
}
