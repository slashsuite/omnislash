import { nextStep } from "../src/server/jasper/messages.ts";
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
import { validateWorkspace } from "../src/server/jasper/workspace.ts";
import { createRequest } from "../../cli/src/release-intake.ts";

const denied = "You do not have the role for this action on this release. Reload the page. If the role is yours, ask an administrator to check it.";
const inactive = "This release is no longer in active Intake. Open Overview to see its stage.";

test("only exact dashboard errors with an optional period get a next step", () => {
  for (const [message, expected] of [
    ["Current assignment required", denied],
    ["Decision role required", denied],
    ["Active Intake required", inactive],
    ["Invalid, restricted or stale staff record", "The staff rule was not saved. It changed, it is restricted, or a value is missing. Reload the page and try again."],
  ] as const) {
    expect(nextStep(message)).toBe(expected);
    expect(nextStep(message + ".")).toBe(expected);
    for (const other of [message + "..", message.toLowerCase(), message + " ", message + ". Reload."])
      expect(nextStep(other)).toBe(other);
  }
  for (const message of ["Write owner required", "not an active staff member", "A reason is required.",
    "Only the assigned PM, IO or deputy IO can edit these items."]) expect(nextStep(message)).toBe(message);
});

test("built Intake protects the release and reflects sponsor assignment", async () => {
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
  const path = "/projects/releases/PRJ-1/R1/intake";
  try {
    expect((await get(path, "")).headers.get("location")).toContain("/projects/sign-in");
    expect(await (await get("/projects")).text()).toContain("New request");
    await createRequest(store, { employment: async () => "active" }, { personId }, {
      title: "Stock review", business: "Warehouse", problem: "Counts take too long",
      whoToday: "Clerks use paper", volume: "Daily", success: "Faster counts", safeExample: "Box of pens",
    });
    const page = async (url = path) => (await (await get(url)).text()).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    const bare = await get("/projects/releases/PRJ-1/R1");
    expect(bare.status).toBe(200);
    expect((await get("/projects/releases/PRJ-1/R1/unknown")).status).toBe(404);
    expect(await bare.text()).toContain('aria-label="Release pages"');
    const demo = await createRequest(store, { employment: async () => "active" }, { personId }, {
      workspace: "test", title: "Practice order", business: "Training", problem: "Slow",
      whoToday: "Team", volume: "Daily", success: "Faster", safeExample: "Pencils",
    });
    expect(demo.key).toBe("TEST-1");
    const testIntake = path.replace("PRJ-1", demo.key);
    expect(await page(testIntake)).toContain(">Edit<");
    const assets = join(dist, "server/assets");
    const id = readdirSync(assets).map(file =>
      /id: "([0-9a-f]+)",\s*name: "saveJasperRequest"/.exec(readFileSync(join(assets, file), "utf8"))?.[1]).find(Boolean);
    expect(id).toBeTruthy();
    const data = { initiative: demo.key, release: "R1", revision: 1, personId, fields: {
      title: "Practice order", business: "Training", problem: "Missing pencils",
      whoToday: "Team", volume: "Daily", success: "Faster", safeExample: "Pencils",
    } };
    const post = async (token: string, fn = id, payload: unknown = data) => {
      const response = await fetch(new URL(`/_serverFn/${fn}`, server.url), {
        method: "POST", headers: { "content-type": "application/json", "x-tsr-serverFn": "true",
          "sec-fetch-site": "same-origin", cookie: "jasper_session=" + token },
        body: JSON.stringify(toJSON({ data: payload })),
      });
      expect(response.ok).toBe(true);
      return fromCrossJSON(await response.json(), { refs: new Map() });
    };
    for (const name of ["other", "jasper-smoke"]) {
      await createSigninSession(store, { google_sub: name, email: name === "jasper-smoke" ? "lead@example.test" : name + "@example.test", name, hd: domain }, name);
      expect(await (await get(testIntake, "jasper_session=" + name)).text()).not.toContain(">Edit<");
      await post(name);
    }
    await post("");
    expect(await page(testIntake)).not.toContain("Missing pencils");
    await post("intake-token");
    expect(await page(testIntake)).toContain("Missing pencils");
    const header = (html: string) => html.match(/<header\b[^>]*>.*?<\/header>/s)?.[0];
    for (const suffix of ["", "/requests/new", "/my-work", "/steering"]) {
      const testPath = "/projects/test" + suffix;
      expect(header(await page(testPath))).toContain(">TEST<");
      expect(await page("/projects" + suffix)).not.toContain(">TEST<");
      expect((await get(testPath, "")).headers.get("location")).toContain("/projects/sign-in");
    }
    for (const screen of ["intake", "current-process", "gate", "scoping"]) {
      const live = path.replace("intake", screen);
      const testPath = live.replace("PRJ-1", demo.key);
      const valid = await page(testPath);
      expect(header(valid)).toContain(">TEST<");
      expect(valid.match(/>TEST</g)).toHaveLength(1);
      const liveHtml = await page(live);
      expect(liveHtml).not.toContain(">TEST<");
      for (const [html, title] of [[valid, "Practice order"], [liveHtml, "Stock review"]] as const) {
        const markup = html.replaceAll("<!-- -->", "");
        expect(markup.match(/<h1[^>]*>.*?<\/h1>/g)?.map(h => h.replace(/<[^>]+>/g, ""))).toEqual([title]);
        expect(markup).toContain("Stage 1 of 7: Intake");
        expect(markup).toContain("Release R1");
        expect(markup).not.toContain('aria-label="Stages"');
        const nav = markup.match(/<nav[^>]*aria-label="Release pages"[^>]*>(.*?)<\/nav>/s)?.[1];
        const current = nav?.match(/<a [^>]*aria-current="page"[^>]*>/g);
        expect(current).toHaveLength(1);
        expect(current?.[0]).toContain('/R1/' + screen + '"');
      }
      expect((await get(testPath, "")).headers.get("location")).toContain("/projects/sign-in");
      const missing = await page(testPath.replace("R1", "R9"));
      expect(missing).not.toContain('aria-label="Release pages"');
      if (screen === "gate") {
        expect(valid).toContain("TEST-1/R1");
        expect(missing).toContain("This page is not available to you.");
      } else {
        expect(missing).not.toContain("Practice order");
      }
    }
    const projects = await page("/projects");
    const practice = await page("/projects/test");
    expect(projects).toContain("Stock review");
    expect(projects).not.toContain("Practice order");
    expect(practice).toContain("Practice order");
    expect(practice).not.toContain("Stock review");
    for (const list of [projects, practice]) {
      expect(list).toMatch(/<dt>Initiatives<\/dt><dd[^>]*>1<\/dd>/);
      expect(list).toMatch(/<dt>Active releases<\/dt><dd[^>]*>1<\/dd>/);
    }
    const at = new Date().toISOString();
    const email = "staff@example.test";
    await store.q.insert(store.t.staffRole).values({ role: "pm", email, set_by: "CEO", set_at: at });
    await store.q.insert(store.t.projectRole).values({ initiative_key: "PRJ-1", role: "pm", email, assigned_by: "CEO", assigned_at: at });
    const before = await page();
    expect(before).toContain(">Save budget<");
    expect(before).toContain(">Start discovery<");
    expect(before).not.toContain(">Reject<");
    expect(before).not.toContain(">Send back<");
    const overview = await page("/projects/releases/PRJ-1/R1");
    expect(overview).toContain("Record the discovery budget.");
    expect(overview).not.toContain("Assign a sponsor.");
    for (const text of ["Stock review", "Stage 1 of 7: Intake", "No sponsor yet", "Counts take too long",
      "PM must record overlap", "Record the discovery budget."]) {
      expect(before).toContain(text);
    }
    await store.q.insert(store.t.projectRole).values({
      initiative_key: "PRJ-1", role: "sponsor", email: "lead@example.test", assigned_by: "CEO", assigned_at: new Date().toISOString(),
    });
    const after = await page();
    expect(after).not.toContain(">Save budget<");
    expect(after).toContain("Sponsor lead@example.test");
    expect(after).toContain("Decision history");
    const reviewId = readdirSync(assets).map(file =>
      /id: "([0-9a-f]+)",\s*name: "reviewJasperIntake"/.exec(readFileSync(join(assets, file), "utf8"))?.[1]).find(Boolean);
    expect(reviewId).toBeTruthy();
    const lead = await createSigninSession(store, {
      google_sub: "lead", email: "lead@example.test", name: "Lead", hd: domain,
    }, "lead-token");
    const review = (token: string, action: object, revision = 1, workspace = "live") => post(token, reviewId, {
      initiative: "PRJ-1", release: "R1", revision, workspace, action, personId: lead,
    });
    const back = { type: "send_back", reason: "Clarify counts" };
    const leadPage = async () => (await (await get(path, "jasper_session=lead-token")).text()).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    expect(await leadPage()).toMatch(/<button[^>]*disabled[^>]*>Start discovery/);
    expect(after).not.toContain(">Start discovery<");
    for (const token of ["", "jasper-smoke"]) expect(await review(token, back)).toEqual({ result: null });
    expect(await review("intake-token", back)).toEqual({ result: { error: denied } });
    await review("lead-token", back, 1, "test");

    expect(await store.q.select().from(store.t.intakeDecision)).toEqual([]);
    await review("lead-token", back);
    expect(await page()).toContain("Clarify counts");
    expect(await leadPage()).not.toContain(">Start discovery<");
    await post("intake-token", id, { ...data, initiative: "PRJ-1", fields: { ...data.fields, volume: "Weekly" } });
    expect(await leadPage()).toContain("Weekly");
    await review("lead-token", { type: "reject", reason: "Already covered" }, 2);
    expect(await review("lead-token", back, 2)).toEqual({ result: { error: inactive } });
    expect(await page()).toContain("Release closed");
    expect(await page()).toContain("Already covered");
    expect(await page()).toContain("Clarify counts");
    expect(after).not.toContain("CEO must assign a sponsor");
    expect(await page(path.replace("PRJ-1", "PRJ-99"))).toContain("No project PRJ-99");
    expect(await page(path.replace("R1", "R9"))).toContain("No release PRJ-1 R9");
  } finally {
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});

test("workspace input rejects unknown and missing values", () => {
  for (const value of ["TEST", "", "other", null, undefined]) {
    expect(() => validateWorkspace(value as "test")).toThrow("Invalid workspace");
  }
});
