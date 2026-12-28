import { reviewPopia } from "../../cli/src/popia-review.ts";
import { staffDirectoryFor } from "../../cli/src/staff-admin.ts";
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

test("signed-out POPIA calls cannot write and viewer hydration excludes private fields", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  const domain = "example.test";
  await setConfig(store, "jasper_signin_domain", domain);
  const personId = await createSigninSession(store, {
    google_sub: "requester", email: "staff@example.test", name: "Staff", hd: domain,
  }, "intake-token");
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({
    ssr, sidecar, clientDir: join(dist, "client"), swSource: null,
    jasperAuth: {
      domain: async () => domain,
      async load() { throw new Error("Unexpected OAuth"); },
      async fetch() { throw new Error("Unexpected network request"); },
    },
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...handler });
  const get = (path: string, cookie = "jasper_session=intake-token") =>
    fetch(new URL(path, server.url), { redirect: "manual", headers: { cookie } });
  const path = "/projects/releases/PRJ-1/R1/popia";
  try {
    expect((await get(path, "")).headers.get("location")).toContain("/projects/sign-in");
    expect(await (await get("/projects")).text()).toContain("New request");
    await createRequest(store, { employment: async () => "active" }, { personId }, {
      title: "Stock review", business: "Warehouse", problem: "Counts take too long",
      whoToday: "Clerks use paper", volume: "Daily", success: "Faster counts", safeExample: "Box of pens",
    });
    const { popiaItem } = store.t;
    const { createItem } = await import("../../cli/src/items.ts");
    const id = await createItem(store, { type: "reference", title: "Private attachment", body: "Private note" });
    await store.q.insert(popiaItem).values({
      initiative: "PRJ-1", release: "R1", pop_id: "POP-1", discovery: 1, applicable: 1,
      evidence: JSON.stringify([id]), reason: "Private explanation", recorded_by: "manager@example.test",
      decided_by: "reviewer@example.test", decision: "cleared", reopened_reason: "Private correction",
    });
    const html = await (await get(path)).text();
    expect(html).toContain("Accountability");
    expect(html).toContain("Cleared");
    for (const secret of ["Private attachment", "Private note", "Private explanation", "Private correction",
      "manager@example.test", "reviewer@example.test", "recordedBy", "decidedBy", "reopenedReason"])
      expect(html).not.toContain(secret);
    const assets = join(dist, "server/assets");
    const fn = readdirSync(assets).map(file =>
      /id: "([0-9a-f]+)",\s*name: "saveJasperPopia"/.exec(readFileSync(join(assets, file), "utf8"))?.[1]).find(Boolean);
    expect(fn).toBeTruthy();
    const post = async (cookie: string, data: object) => {
      const response = await fetch(new URL(`/_serverFn/${fn}`, server.url), {
        method: "POST", headers: { cookie, "content-type": "application/json", "x-tsr-serverFn": "true", "sec-fetch-site": "same-origin" },
        body: JSON.stringify(toJSON({ data })),
      });
      expect(response.ok).toBe(true);
      return fromCrossJSON(await response.json(), { refs: new Map() });
    };
    expect(await post("", {})).toMatchObject({ result: null });
    await store.q.update(popiaItem).set({ decision: null, decided_by: null, reopened_reason: null });
    const before = await store.q.select().from(popiaItem);
    const input = {
      initiative: "PRJ-1", release: "R1", workspace: "live", revision: 1,
      action: { type: "sign", id: "POP-1", revision: before[0]!.revision, decision: "cleared" },
    } as const;
    await expect(reviewPopia(store, staffDirectoryFor(store), { personId }, input)).rejects.toThrow("Decision role required");
    expect(await post("jasper_session=intake-token", input)).toEqual({ result: {
      error: "You do not have the role for this action on this release. Reload the page. If the role is yours, ask an administrator to check it.",
    } });
    expect(await store.q.select().from(popiaItem)).toEqual(before);
  } finally {
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});
