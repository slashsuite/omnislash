import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fromCrossJSON, toJSON } from "seroval";
import { readSteering } from "../src/server/jasper/steering.ts";
import { sessionPerson } from "../src/server/jasper/person.ts";
import { today } from "../../cli/src/commands/standup.ts";
import { join } from "node:path";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { settingFor } from "../../cli/src/settings.ts";
import { bootstrapCeo, resolveActor, setCompanyRole } from "../../cli/src/staff.ts";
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
    const assets = join(dist, "server/assets");
    const fn = readdirSync(assets).map(file =>
      /id: "([0-9a-f]+)",\s*name: "decideSteering"/.exec(readFileSync(join(assets, file), "utf8"))?.[1]).find(Boolean);
    expect(fn).toBeTruthy();
    for (const subject of ["staff", "jasper-smoke"]) {
      const cookie = "jasper_session=" + subject;
      const address = subject + "@example.com";
      await createSigninSession(store, { google_sub: subject, email: address, name: "Viewer", hd: "example.com" }, subject);
      if (subject === "jasper-smoke") await setCompanyRole(store, directory, ceo, "steering_recorder", address);
      const denied = await (await get(cookie)).text();
      expect(denied).toContain("Only the steering recorder can record this decision.");
      for (const control of [">Start<", ">Wait<", ">CEO<", 'type="date"']) expect(denied).not.toContain(control);
      const response = await fetch(new URL("/_serverFn/" + fn, server.url), {
        method: "POST", headers: { cookie, "content-type": "application/json", "x-tsr-serverFn": "true", "sec-fetch-site": "same-origin" },
        body: JSON.stringify(toJSON({ data: { releaseId: release.id, expectedN: 0, move: "start" } })),
      });
      expect(response.ok).toBe(true);
      expect(fromCrossJSON(await response.json(), { refs: new Map() })).toEqual({ result: {
        ok: false, message: subject === "jasper-smoke" ? "Sign in to record a decision"
          : "You do not have the role for this action on this release. Reload the page. If the role is yours, ask an administrator to check it.",
      } });
      expect(await store.q.select().from(store.t.steeringDecision)).toHaveLength(0);
    }
    await recordSteering(store, { directory }, { personId }, {
      releaseId: release.id, move: "wait", on: "2026-12-03", nextReviewOn: "2026-12-15", expectedN: 0,
    });
    const after = await page();
    expect(after).toContain("Waiting until 2026-12-15");
    expect(after).toContain("Decision recorded. No page can record the next decision yet.");
    expect(after).not.toContain(">Start<");
  } finally {
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});

test("Steering denies missing staff, isolates one failed decision lookup and sanitizes read failures", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  try {
    const domain = "example.test", email = "recorder@example.test", token = crypto.randomUUID();
    await setConfig(store, "jasper_signin_domain", domain);
    const personId = await createSigninSession(store, { google_sub: email, email, name: "Recorder", hd: domain }, token);
    const directory = staffDirectoryFor(store);
    await bootstrapCeo(store, directory, "chief@example.test");
    await setCompanyRole(store, directory, "chief@example.test", "steering_recorder", email);
    const { key } = await createInitiative(store, { title: "Restricted release", business: "Operations" });
    const { id } = await openRelease(store, key, { stage: 5 });
    const missing = await sessionPerson(store, { employment: async () => "unknown" }, token, domain);
    expect(missing?.staff).toBeNull();
    const session = { token, domain, smoke: false, person: missing! };
    expect(await readSteering("live", async () => session)).toBeNull();

    const person = await sessionPerson(store, directory, token, domain);
    expect(person?.staff).toBeTruthy();
    const current = async () => ({ ...session, person: person! });
    const calls: unknown[] = [];
    const result = await readSteering("live", current, (db, directory, who, context) => {
      calls.push({ who, context });
      return resolveActor(db, context?.decision === "wait" ? {
        async employment() { throw new Error("Restricted directory detail"); },
      } : directory, who, context);
    });
    expect(calls).toEqual(["start", "wait", "ceo"].map(decision => ({
      who: { personId }, context: { releaseId: id, decision },
    })));
    expect(result).toMatchObject({ today: today(), rows: [{ can: { start: true, wait: false, ceo: true } }] });
    expect(JSON.stringify(result)).not.toContain(email);
    expect(JSON.stringify(result)).not.toContain("steering_recorder");
    expect(await readSteering("live", current, async () => null)).toMatchObject({
      rows: [{ can: { start: false, wait: false, ceo: false } }],
    });
    provideStore(async () => { throw new Error("Restricted release"); });
    expect(await readSteering("live", current)).toEqual({ kind: "failed" });
  } finally {
    db.close();
  }
});
