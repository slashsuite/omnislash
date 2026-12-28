// OS-146: the Models page's one write path. The same-origin guard runs before the store is opened, the
// TLS-or-loopback gate refuses a cleartext LAN request with nothing stored, and a value model-routes.ts rejects
// comes back as its own message with nothing stored.
import { describe, expect, test, spyOn } from "bun:test";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { getConfig, setConfig } from "../../../apps/cli/src/config.ts";
import { MODEL_ROUTES_KEY } from "../../../apps/cli/src/model-routes.ts";
import { editModels, loadModelsView } from "../src/server/model-routes.ts";
import { configIo } from "../src/server/config-io.ts";
import type { SectionEdit } from "../src/server/model-sections.ts";
import { CrossSiteRequestError } from "../src/server/same-origin.ts";

const SEED = JSON.stringify({
  active: "claude",
  profiles: { claude: { routes: { "builder.complex": { chain: ["opus"] } } } },
});

function world(): { store: Store; stored: () => Promise<string | null> } {
  const store = sqliteStoreFor(freshDb());
  return { store, stored: () => getConfig(store, MODEL_ROUTES_KEY) };
}

async function seeded() {
  const w = world();
  await setConfig(w.store, MODEL_ROUTES_KEY, SEED);
  return w;
}

const post = (url: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  new Request(url, { method: "POST", headers });

const value = { chain: ["c:sonnet", "c:haiku"], efforts: ["high", null] };
const SET: SectionEdit = { section: "builders", active: "claude", ranges: [{ from: 1, to: 10, value }] };
const read = (store: Store) => loadModelsView(configIo(store), null, { filePath: "" });
describe("editModels gate", () => {
  test("a cleartext request from the LAN is refused and model_routes is unchanged", async () => {
    const w = await seeded();
    const r = await editModels(
      { request: post("http://192.168.0.5/_serverFn/x"), store: async () => w.store },
      SET,
      null,
      "/nowhere",
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("refusing to change model routes over http://192.168.0.5");
    expect(await w.stored()).toBe(SEED);
  });

  for (const url of ["https://dash.example.test/_serverFn/x", "http://127.0.0.1:3000/_serverFn/x"]) {
    test(`${new URL(url).protocol}//${new URL(url).hostname} saves`, async () => {
      const w = await seeded();
      const r = await editModels({ request: post(url), store: async () => w.store }, SET, null, "/nowhere");
      expect(r.ok).toBe(true);
      expect((await read(w.store)).bands).toEqual([{ from: 1, to: 10, value, source: "server" }]);
      expect(JSON.parse((await w.stored())!).profiles.claude.routes).toEqual({ "builder.1-10": value });
    });
  }

  test("a cross-site request throws before the store getter runs", async () => {
    let opened = false;
    const ctx = {
      request: post("https://dash.example.test/_serverFn/x", { "sec-fetch-site": "cross-site" }),
      store: async () => {
        opened = true;
        return world().store;
      },
    };
    await expect(editModels(ctx, SET, null, "/nowhere")).rejects.toBeInstanceOf(CrossSiteRequestError);
    expect(opened).toBe(false);
  });
});

test("server defaults name Claude providers, preserving other bare defaults for validation", async () => {
  const w = world();
  await setConfig(w.store, "spinoff_tier_models", JSON.stringify({ medium: "gemini-4-neon" }));
  const view = await read(w.store);
  expect(view.bands.map((b) => b.value.chain)).toEqual([
    ["claudeAgent:claude-haiku-5-5"],
    ["gemini-4-neon"],
    ["claudeAgent:claude-opus-5-5"],
  ]);
  const ctx = { request: post("https://d.test/"), store: async () => w.store };
  const result = await editModels(ctx, { active: null, section: "builders", ranges: view.bands }, null, "");
  expect(result).toEqual({ ok: false, error: expect.stringContaining("has no provider") });
  expect(await w.stored()).toBeNull();
});

test("host selection, inherited roles, local readers and builder bands stay separate from legacy server efforts", async () => {
  const w = world();
  const routes = { "builder.1-10": { chain: ["a:first", "b:second"], effort: "high" } };
  await setConfig(w.store, MODEL_ROUTES_KEY, JSON.stringify({ active: "server", profiles: { server: { routes } } }));
  const file = {
    path: "/host",
    active: "host",
    fallback: [],
    profiles: { host: { builder: {}, review: { opus: "local-reader" }, routes: { "builder.1-10": { chain: ["c:local"] } } } },
  };
  const view = await loadModelsView(configIo(w.store), file, { filePath: "" });
  expect(view.hostSelection).toBe(true);
  expect(view.active).toBe("server");
  expect(view.bands[0]!.value.efforts).toEqual(["high", "high"]);
  expect(view.local[0]!.value.chain).toEqual(["c:local"]);
  expect(view.routes.find((r) => r.route === "role.muse")).toMatchObject({
    explicit: false,
    value: { chain: ["a:first", "b:second"] },
    local: { chain: ["c:local"] },
  });
  expect(view.localReview?.readers.opus?.model).toBe("local-reader");
  expect(view.review.readers.opus?.model).not.toBe("local-reader");
  const result = await editModels(
    { request: post("https://d.test/"), store: async () => w.store },
    { section: "builders", active: view.active, ranges: view.bands },
    file,
    "",
  );
  expect(result.ok).toBe(true);
  expect((await read(w.store)).bands).toEqual(view.bands);
  expect(await w.stored()).not.toContain("local");
});

test("both range sets reject gaps and overlaps without storing partial edits", async () => {
  const w = await seeded();
  const ctx = { request: post("https://d.test/"), store: async () => w.store };
  for (const start of [5, 7]) {
    const ranges = [
      { from: 1, to: 5, value },
      { from: start, to: 10, value },
    ];
    const review = {
      readers: { opus: { model: "claude-opus" } },
      tiers: ranges.map(({ from, to }) => ({ from, to, legs: ["opus"] })),
    };
    for (const edit of [
      { section: "builders", ranges },
      { section: "reviews", review },
    ] as const) {
      const result = await editModels(ctx, { ...edit, active: "claude" }, null, "");
      expect(result).toEqual({ ok: false, error: expect.stringContaining(start === 5 ? "overlap" : "gap") });
      expect(await w.stored()).toBe(SEED);
    }
  }
});

describe("section writes", () => {
  test("validates every row before one write, rejecting stale and cross-section edits", async () => {
    const w = await seeded();
    const ctx = { request: post("https://d.test/"), store: async () => w.store };
    const write = spyOn(w.store.q, "insert");
    const value = { chain: ["c:first", "c:second"], efforts: [null, "high"] };
    const first = { route: "role.muse", value };
    const second = { route: "role.sentinel", value };
    const edit = { active: "claude", section: "roles" as const, changes: [first, second] };
    for (const invalid of [
      { ...edit, active: "old" },
      { ...edit, changes: [first, { ...second, route: "reviewer" }] },
      { ...edit, changes: [first, { ...second, value: { ...value, efforts: ["high"] } }] },
      { ...edit, changes: [first, { ...second, value: { ...value, efforts: ["bad", null] } }] },
    ]) {
      expect((await editModels(ctx, invalid, null, "")).ok).toBe(false);
    }
    expect(write).toHaveBeenCalledTimes(0);
    expect((await editModels(ctx, edit, null, "")).ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    expect(JSON.parse((await w.stored())!).profiles.claude.routes).toEqual({
      "builder.complex": { chain: ["opus"] },
      "role.muse": value,
      "role.sentinel": value,
    });
  });
});

test("a retired reader is refused instead of silently dropping the edit", async () => {
  const w = await seeded();
  const ctx = { request: post("https://d.test/"), store: async () => w.store };
  const review = {
    readers: { opus: { model: "claude-opus" }, deepseek: { model: "unused" } },
    tiers: [{ from: 1, to: 10, legs: ["opus"] }],
  };
  const result = await editModels(ctx, { active: "claude", section: "reviews", review }, null, "");
  expect(result).toEqual({ ok: false, error: expect.stringContaining("deepseek") });
  expect(await w.stored()).toBe(SEED);
});

test("review saves refuse an unsupported provider before writing", async () => {
  const w = await seeded();
  const ctx = { request: post("https://d.test/"), store: async () => w.store };
  const review = {
    readers: { opus: { model: "other:model" } },
    tiers: [{ from: 1, to: 10, legs: ["opus"] }],
  };
  const result = await editModels(ctx, { active: "claude", section: "reviews", review }, null, "");
  expect(result).toEqual({ ok: false, error: expect.stringContaining("claude, claudeAgent, antigravity, codex") });
  expect(await w.stored()).toBe(SEED);
  review.readers.opus.model = "codex:gpt-6.3-astra";
  expect((await editModels(ctx, { active: "claude", section: "reviews", review }, null, "")).ok).toBe(true);
});
