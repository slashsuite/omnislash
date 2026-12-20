import { preparePackage } from "./package-snapshot-story.ts";
import { expect, test } from "bun:test";
import type { ApiTransport } from "../src/api/client.ts";
import { createObApi } from "../src/api/server.ts";
import { sqliteStoreFor } from "../src/db/store.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";

test("release package reads match locally and through the admin API", async () => {
  const db = freshDb();
  try {
    const store = sqliteStoreFor(db);
    const { id, releaseId, freeze, add } = await preparePackage(store);
    await freeze();
    await add("scope", "Additional scope");
    await add("requirement", "Additional requirement");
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
    for (const args of [["list"], ["snapshots", releaseId], ["snapshot", id], ["compare", id, "S8", "F10"], ["compare", id, "S8", "S99"]]) {
      for (const flags of [[], ["--json"]]) {
        const command = ["release", ...args, ...flags];
        const local = await runCli(db.filename, command);
        const remote = await runCli(clientDb, command, { api: { base: "https://ob.example.test", token, transport } });
        expect(remote).toEqual(local);
        if (args.includes("S99")) {
          expect(local.code).toBe(1);
          expect(local.err).toContain("S99 is not in");
        } else {
          expect(local.code).toBe(0);
          if (args[0] === "compare" && flags.length) expect(JSON.parse(local.out).map((r: { key: string }) => r.key)).toEqual(["F10", "S8"]);
        }
      }
    }
  } finally {
    db.close();
  }
});
