import { expect, test } from "bun:test";
import { join } from "node:path";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { settingFor } from "../../cli/src/settings.ts";
import { bootstrapCeo, setCompanyRole } from "../../cli/src/staff.ts";
import { staffDirectoryFor } from "../../cli/src/staff-admin.ts";
import { recordSteering } from "../../cli/src/steering.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";

test("Steering requires sign-in and replaces the decision controls after Wait", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({ ssr, sidecar, clientDir: join(dist, "client"), swSource: null,
    jasperAuth: {
      domain: () => settingFor(store, "jasper_signin_domain"),
      async load() { throw new Error("Unexpected login"); },
      async fetch() { throw new Error("Unexpected network request"); },
    },
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...handler });
  const get = (cookie = "") => fetch(server.url.origin + "/projects/steering", { redirect: "manual", headers: { cookie } });
  try {
    await setConfig(store, "jasper_signin_domain", "example.com");
    const email = "recorder@example.com", ceo = "chief@example.com", token = crypto.randomUUID();
    const personId = await createSigninSession(store, { google_sub: email, email, name: "Sam", hd: "example.com" }, token);
    const directory = staffDirectoryFor(store);
    await bootstrapCeo(store, directory, ceo);
    await setCompanyRole(store, directory, ceo, "steering_recorder", email);
    const signedOut = await get();
    expect(signedOut.status).toBe(307);
    expect(signedOut.headers.get("location")).toContain("/projects/sign-in");
    const page = async () => (await get("jasper_session=" + token)).text();
    expect(await page()).toContain("No releases are at Steering.");
    const empty = (await page()).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    expect(empty).not.toContain("<table");
    expect(empty).not.toContain("showing 0 of 0");
    expect(empty).toContain('href="/projects">Back to Projects');
    expect(empty).not.toContain(">Start<");
    const { key, title } = await createInitiative(store, { title: "Scheduling", business: "Operations" });
    const release = await openRelease(store, key, { stage: 5 });
    const demo = await createInitiative(store, { title: "Practice", business: "Training", workspace: "test" });
    const practice = await openRelease(store, demo.key, { stage: 5 });
    const early = await openRelease(store, key, { stage: 3 });
    const before = await page();
    for (const label of [release.id, title, ">Decision</th>", "showing 1 of 1", "Not recorded", ">Start<", ">Wait<", ">CEO<"])
      expect(before).toContain(label);
    expect(before).not.toContain(early.id);
    expect(before).not.toContain(practice.id);
    const testPage = await (await fetch(server.url.origin + "/projects/test/steering", {
      headers: { cookie: "jasper_session=" + token },
    })).text();
    expect(testPage).toContain(practice.id);
    expect(testPage).toContain("showing 1 of 1");
    expect(testPage).not.toContain(release.id);
    await recordSteering(store, { directory }, { personId }, {
      releaseId: release.id, move: "wait", on: "2026-12-03", nextReviewOn: "2026-12-15", expectedN: 0,
    });
    const after = await page();
    expect(after).toContain("Waiting until 2026-12-15");
    expect(after).not.toContain(">Start<");
  } finally {
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});
