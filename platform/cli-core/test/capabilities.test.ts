import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX, OB_API_SCOPABLE_FAMILIES } from "../../../apps/cli/src/api/contract.ts";
import { sha256Hex } from "../../../apps/cli/src/api/scoped-tokens.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { freshDb, freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { capabilityStory } from "../../../apps/cli/test/capability-story.ts";

test("Scoping confirmations and provider proposals on SQLite", async () => {
  const db = freshDb();
  try {
    await capabilityStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("local capability writes reject discarded provider and name inputs", async () => {
  const path = freshDbPath();
  const run = (...args: string[]) => runCli(path, ["capability", ...args, "--by", "PM"]);
  expect((await run("add", "x", "X", "--provider", "PRJ-21")).err).toContain("provider-kind");
  expect((await run("add", "x", "X", "--name", "Y")).err).toContain("--name");
  expect((await run("add", "x", "X")).code).toBe(0);
  expect((await run("need", "x", "--initiative", "PRJ-14", "--release", "R1", "--state", "live")).err).toContain(
    "--state",
  );
  expect((await run("set", "x", "--provider", "PRJ-21")).err).toContain("provider-kind");
  expect((await run("set", "x", "New name")).err).toContain("--name");
  expect((await run("set", "x", "--name", "New name")).code).toBe(0);
  expect((await runCli(path, ["capability", "show", "x"])).out).toContain("New name");
});

test(
  "capability CLI over the admin API",
  async () => {
    const db = freshDb();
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
    const path = freshDbPath();
    async function run(...args: string[]) {
      const result = await runCli(path, ["capability", ...args], { api: { base, token, transport } });
      if (result.code) throw new Error(result.err + result.out);
      return result.out;
    }
    try {
      const key = "id-ocr";
      const by = ["--by", "PM", "--on", "2027-01-07"];
      await run("add", key, "ID OCR", ...by);
      for (const [initiative, day] of [
        ["PRJ-14", "2027-01-08"],
        ["PRJ-9", "2027-01-09"],
      ] as const) {
        const need = [key, "--initiative", initiative, "--release", "R1"];
        await run("need", ...need, ...by);
        expect(await run("show", key)).toContain("unconfirmed");
        await run("confirm", ...need, "--stage", "scoping", "--by", "PM", "--on", day);
      }
      const list = await run("list");
      expect(list).toContain("provider proposal due");
      expect(list).toContain("PRJ-14 R1 · confirmed 2027-01-08");
      expect(list).toContain("1 capabilities");
      await run("propose", key, "--initiative", "PRJ-21", "--by", "PM", "--on", "2027-01-09");
      await run(
        "set",
        key,
        "--provider-kind",
        "provider_project",
        "--provider",
        "PRJ-21",
        "--state",
        "live",
        "--by",
        "PM",
        "--on",
        "2027-03-09",
      );
      expect(JSON.parse(await run("list", "--json"))[0]).toMatchObject({
        state: "live",
        provider: "PRJ-21",
        provider_proposal_due: false,
      });
      expect(JSON.parse(await run("show", key, "--json")).proposal_initiative).toBe("PRJ-21");
      expect(await store.q.select().from(store.t.capability)).toHaveLength(1);
      const res = await api(
        new Request(`http://api-host.local${OB_API_PREFIX}/capabilities`, {
          method: "POST",
          headers: { authorization: "Bearer restricted", "content-type": "application/json" },
          body: JSON.stringify({ key: "other", name: "Other", by: "PM" }),
        }),
      );
      expect(res.status).toBe(403);
    } finally {
      db.close();
    }
  },
  spawnBudget(4),
);
