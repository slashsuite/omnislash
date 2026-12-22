import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fromCrossJSON, toJSON } from "seroval";
import { join } from "node:path";
import { freshDb } from "../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { setConfig } from "../../cli/src/config.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { createRequest } from "../../cli/src/release-intake.ts";

test("built process page protects writes and shows saved evidence", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  const domain = "example.test";
  await setConfig(store, "jasper_signin_domain", domain);
  const personId = await createSigninSession(
    store,
    {
      google_sub: "requester",
      email: "staff@example.test",
      name: "Staff",
      hd: domain,
    },
    "intake-token",
  );
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({
    ssr,
    sidecar,
    clientDir: join(dist, "client"),
    swSource: null,
    jasperAuth: {
      domain: async () => domain,
      async load() {
        throw new Error("Unexpected OAuth");
      },
      async fetch() {
        throw new Error("Unexpected network request");
      },
    },
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...handler });
  const get = (path: string, cookie = "jasper_session=intake-token") =>
    fetch(new URL(path, server.url), { redirect: "manual", headers: { cookie } });
  const path = "/projects/releases/PRJ-1/R1/current-process";
  try {
    expect((await get(path, "")).headers.get("location")).toContain("/projects/sign-in");
    expect(await (await get("/projects")).text()).toContain("New request");
    await createRequest(
      store,
      { employment: async () => "active" },
      { personId },
      {
        title: "Stock review",
        business: "Warehouse",
        problem: "Counts take too long",
        whoToday: "Clerks use paper",
        volume: "Daily",
        success: "Faster counts",
        safeExample: "Box of pens",
      },
    );
    const page = async (url = path) => (await (await get(url)).text()).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "").replaceAll("<!-- -->", "");
    const assets = join(dist, "server/assets");
    const id = readdirSync(assets)
      .map(
        (file) => /id: "([0-9a-f]+)",\s*name: "saveCurrentProcess"/.exec(readFileSync(join(assets, file), "utf8"))?.[1],
      )
      .find(Boolean);
    expect(id).toBeTruthy();
    const post = async (token: string, fn = id, payload: unknown = {}) => {
      const response = await fetch(new URL(`/_serverFn/${fn}`, server.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tsr-serverFn": "true",
          "sec-fetch-site": "same-origin",
          cookie: "jasper_session=" + token,
        },
        body: JSON.stringify(toJSON({ data: payload })),
      });
      expect(response.ok).toBe(true);
      return (fromCrossJSON(await response.json(), { refs: new Map() }) as { result: unknown }).result;
    };
    expect(await page()).toContain("Current process unavailable");
    expect(await page()).toContain("Open Intake");
    expect(await page(path.replace("R1", "R9"))).not.toContain("Open Intake");
    await createSigninSession(store, {
      google_sub: "jasper-smoke", email: "lead@example.test", name: "Smoke", hd: domain,
    }, "smoke-token");
    const at = new Date().toISOString();
    const smokeGate = (await (await get(path.replace("current-process", "gate"), "jasper_session=smoke-token")).text()).replaceAll("<!-- -->", "");
    expect(smokeGate).toContain("It is at stage 1:");
    expect(smokeGate).not.toContain("Open Scoping");
    await store.q.update(store.t.initiativeRelease).set({ stage: 2 });
    expect(await page(path.replace("R1", "R9"))).toContain("Current process unavailable");
    expect(await page(path.replace("current-process", "intake"))).toContain(path);
    expect(await page()).toContain("Read only");
    expect(await page()).toContain("The PM drafts this.");
    expect(await page()).not.toContain("Edit evidence");
    await store.q.update(store.t.initiativeRelease).set({ stage: 3 });
    const reviewed = await page();
    expect(reviewed).toContain("Next · Review only");
    expect(reviewed).not.toContain("Read only");
    await store.q.update(store.t.initiativeRelease).set({ stage: 2 });
    const denied = await (await get(path, "jasper_session=smoke-token")).text();
    expect(denied).toContain("Active staff account required");
    expect(denied).not.toContain("Not drafted yet");
    const payload = {
      initiative: "PRJ-1",
      release: "R1",
      workspace: "live",
      revision: 0,
      action: "save",
      evidence: {
        steps: [{ path: "Main", step: "Count stock", lane: "Warehouse" }],
        exceptions: [],
        noExceptions: true,
        handoffs: [],
        noHandoffs: true,
        fields: [{ name: "Product", source: "Catalogue", location: "Shelf", sensitive: false, handling: "Keep" }],
      },
    };
    expect(await post("intake-token", id, null)).toMatchObject({ error: expect.any(String) });
    expect(await post("intake-token", id, payload)).toMatchObject({ error: expect.any(String) });
    await store.q
      .insert(store.t.staffRole)
      .values({ role: "pm", email: "staff@example.test", set_by: "CEO", set_at: at });
    await store.q
      .insert(store.t.projectRole)
      .values({
        initiative_key: "PRJ-1",
        role: "pm",
        email: "staff@example.test",
        assigned_by: "CEO",
        assigned_at: at,
      });
    expect(await page()).toContain("Staff (PM) drafts this.");
    await store.q.update(store.t.staffRole).set({ ended_at: at });
    expect(await page()).toContain("The PM drafts this.");
    await store.q.update(store.t.staffRole).set({ ended_at: null });
    await store.q.update(store.t.signinPerson).set({ name: "staff@example.test" });
    expect(await page()).toContain("The PM drafts this.");
    await store.q.update(store.t.signinPerson).set({ name: "Staff" });
    await store.q.insert(store.t.heldInput).values({
      id: "process", target: "process:PRJ-1/R1", kind: "number", state: "held",
      held_by: "PM", held_at: at, expires_at: "2099-01-01T00:00:00.000Z",
    });
    const onHold = await page();
    expect(onHold).toContain("Not drafted yet");
    expect(onHold).not.toContain("Edit evidence");
    await store.q.delete(store.t.heldInput);
    expect(await post("intake-token", id, payload)).toEqual({ saved: true });
    const recorded = await page();
    expect(recorded).toContain("Count stock");
    expect(recorded.match(/Gate met when/g)).toHaveLength(4);
    expect(recorded).not.toContain("drafts this");
    expect(recorded).toContain("Awaiting validation");
    expect(await page()).toContain("Record SR-1");
    const baseline = {
      initiative: "PRJ-1",
      release: "R1",
      workspace: "live",
      version: { id: "PRJ-1/R1", revision: 0, process: 0, map: 1, staff: 0, pmSigned: false },
      action: { type: "record" },
    };
    expect(await post("intake-token", id, { ...baseline, confirmed: true })).toMatchObject({
      error: expect.any(String),
    });
    await store.q.insert(store.t.heldInput).values({
      id: "rule", target: "staff-record:PRJ-1/R1:SR-1", kind: "number", state: "held",
      held_by: "PM", held_at: at, expires_at: "2099-01-01T00:00:00.000Z",
    });
    const held = await page();
    expect(held).toContain("Edit evidence");
    expect(held).not.toContain("Record SR-1");
    expect(await post("intake-token", id, baseline)).toMatchObject({ error: expect.any(String) });
    await store.q.delete(store.t.heldInput);
    expect(await post("intake-token", id, baseline)).toEqual({ saved: true });
    expect(
      await post("intake-token", id, {
        ...baseline,
        version: { ...baseline.version, staff: 1 },
        action: { type: "collect", calendar: { confirmed: true } },
      }),
    ).toMatchObject({ error: expect.any(String) });
    expect(await page()).not.toContain("Start collection today");
    expect(await post("intake-token", id, payload)).toMatchObject({ error: expect.stringContaining("Stale") });
    await store.q.update(store.t.initiativeRelease).set({ stage: 3 });
    const later = await page();
    expect(later).toContain("Count stock");
    expect(later).not.toContain("Edit evidence");
  } finally {
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});
