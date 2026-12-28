import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import { cleanupSmokeRun } from "../../cli/src/jasper-smoke.ts";
import { setConfig } from "../../cli/src/config.ts";
import { openStore } from "../../cli/src/db/store.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import { binary, browserArgs, readTrace, verdict } from "./runner.ts";

const bin = await binary();
const dir = mkdtempSync(join(tmpdir(), "jasper-proof-"));
const host = { hostname: "127.0.0.1", port: 0 };
async function fixture() {
  const server = Bun.serve({ ...host, fetch: () => new Response(Bun.file(join(import.meta.dir, "fixture/index.html"))) });
  try {
    for (const broken of [1, 0]) {
      const trace = join(dir, String(broken));
      const child = Bun.spawn([bin, "browser", "test", server.url.origin + "/?broken=" + broken,
        join(import.meta.dir, "fixture/spec.ts"), ...browserArgs, "--time-limit", "5s", "--output-path", trace]);
      const exit = await child.exited;
      const lines = await readTrace(bin, trace);
      const result = verdict(exit, lines);
      console.log({ broken, exit, violations: result.violations });
      assert.equal(exit, broken ? 2 : 0);
      assert(lines?.includes("journey:step"));
      assert.deepEqual(result.violations, broken ? [{ name: "markerPersists" }] : []);
    }
  } finally { await server.stop(true); }
}

async function dashboard() {
  const path = join(dir, "proof.sqlite");
  const store = await openStore({ kind: "sqlite", path, create: true });
  await setConfig(store, "jasper_signin_domain", "example.com");
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({ ssr, sidecar, clientDir: join(dist, "client"), swSource: null,
    jasperAuth: { async fetch() { throw Error("Unexpected fetch"); }, domain: async () => "example.com", async load() { throw Error("Unexpected OAuth"); } } });
  for (const workspace of ["live", "test"] as const) {
    const root = await createInitiative(store, { title: "Unrelated", business: "Other", workspace });
    await openRelease(store, root.key);
  }
  const { initiative, initiativeRelease, releaseIntake, signinSession } = store.t;
  const unrelated = async () => ({
    roots: await store.q.select().from(initiative).orderBy(initiative.key),
    releases: await store.q.select().from(initiativeRelease).orderBy(initiativeRelease.id),
  });
  let before = await unrelated();
  let fault = "";
  let posts = 0;
  const server = Bun.serve({ ...host, ...handler, async fetch(req, srv) {
    const path = new URL(req.url).pathname;
    if (req.method === "POST") {
      posts++;
      if (fault === "failed") return new Response("", { status: 500 });
      const response = await handler.fetch(req, srv);
      if (fault === "lost") return new Response("", { status: 503 });
      if (fault === "timeout") await Bun.sleep(7000);
      return response;
    }
    if ((fault === "account" || fault === "workspace") && path === "/projects/test/requests/new") {
      // Keep the marker and a working submit button. Change only the name or route.
      const name = fault === "account" ? "Jasper smoke test extra" : "Jasper smoke test";
      const live = fault === "workspace" ? '<script>history.replaceState(null, "", "/projects/requests/new")</script>' : "";
      return new Response(`<html data-hydrated=true>${live}<header><span data-test-workspace>TEST</span></header>
        <aside><p data-account-name>${name}</p></aside>
        <main><h1>New request</h1><form method=post><button type=submit>Save</button></form></main>`, {
        headers: { "Content-Type": "text/html" },
      });
    }
    if (fault === "marker" && path === "/projects/test/requests/new") {
      const res = await handler.fetch(req, srv);
      return new HTMLRewriter().on("header [data-test-workspace]", {
        element(el) { el.setAttribute("style", "visibility:hidden"); },
      }).transform(res!);
    }
    if (fault === "redirect" && path === "/projects/test/requests/new") return Response.redirect(new URL("/projects", req.url));
    if (path === "/projects/test/steering" && fault === "wrong") {
      return new Response("<html data-hydrated=true><header><span data-test-workspace>TEST</span></header><main><h1>Steering</h1></main>", {
        headers: { "Content-Type": "text/html" },
      });
    }
    if (path === "/projects/test/steering" && fault === "fixture") {
      const root = (await unrelated()).roots.find(r => r.smoke_run_id);
      assert(root);
      const res = await handler.fetch(req, srv);
      return new HTMLRewriter().on("body", { element(el) { el.append(root.title); } }).transform(res!);
    }
    if (fault === "cleanup" && path === "/projects/test/steering") {
      await store.q.update(releaseIntake).set({ revision: 2 });
    }
    if (fault === "broken" && new URL(req.url).pathname.endsWith(".js")) {
      return new Response("", { headers: { "Content-Type": "text/javascript" } });
    }
    return handler.fetch(req, srv);
  } });
  try {
    for (const [mode, exit, result] of [
      ["journey", 0, "pass"], ["healthy", 0, "pass"], ["broken", 2, "fail"], ["missing", 1, "error"],
      ["account", 2, "fail"], ["workspace", 2, "fail"],
      ["marker", 2, "fail"], ["redirect", 2, "fail"], ["failed", 2, "fail"], ["lost", 2, "fail"],
      ["timeout", 2, "fail"], ["cleanup", 1, "error"], ["sha", 1, "error"],
      ["wrong", 2, "fail"], ["fixture", 2, "fail"], ["populated", 0, "pass"],
    ] as const) {
      if (mode === "populated") {
        const root = await createInitiative(store, { title: "Another release", business: "Other", workspace: "test" });
        await openRelease(store, root.key, { stage: 5 });
        before = await unrelated();
      }
      fault = mode;
      posts = 0;
      const child = Bun.spawn([process.execPath, "smoke/run.ts", "--origin", server.url.origin, "--test-store", path,
        ...(mode === "healthy" ? [] : ["--test-journey"]), "--expect-sha", mode === "sha" ? "0".repeat(40) : process.env.BUILD_COMMIT!, "--time-limit", "5s"], {
        env: { ...process.env, XDG_STATE_HOME: dir, PATH: mode === "missing" ? "" : dir }, stdout: "pipe",
      });
      const output = await new Response(child.stdout).text();
      assert(!/jasper_session|[a-f0-9]{64}|\?/.test(output));
      console.log(mode, output);
      assert.equal((await store.q.select().from(signinSession)).length, 0);
      assert.equal(await child.exited, exit);
      const report = JSON.parse(output);
      assert.equal(report.result, result);
      if (mode === "account") assert.equal(report.failed_step, "save");
      if (mode === "workspace" || mode === "marker") assert.equal(report.failed_step, "form");
      if (mode === "redirect") assert.equal(report.failed_step, "unexpectedAction");
      if (mode === "broken") assert(report.violations.some(({ name }: { name: string }) => name === "jasperHydrates"));
      if (mode === "missing") assert.equal(report.failed_step, "bombadil");
      if (mode === "wrong" || mode === "fixture") assert.equal(report.failed_step, "testSteering");
      assert.equal(posts, ["journey", "failed", "lost", "timeout", "cleanup", "wrong", "fixture", "populated"].includes(mode) ? 1 : 0);
      if (mode === "cleanup") {
        assert.equal(report.failed_step, "cleanup");
        const root = (await unrelated()).roots.find(r => r.smoke_run_id);
        assert(root?.smoke_run_id);
        await store.q.update(releaseIntake).set({ revision: 1 });
        await cleanupSmokeRun(store, root.smoke_run_id);
      }
      assert.deepEqual(await unrelated(), before);
      assert.deepEqual(await store.q.select().from(releaseIntake), []);
      console.log(mode, "no sessions or synthetic requests remain");
    }
  } finally {
    await server.stop(true);
    sidecar.stop();
    await store.close();
  }
}

try {
  const shell = Bun.which("chrome-headless-shell");
  assert(shell, "Put chrome-headless-shell on PATH");
  symlinkSync(shell, join(dir, "chrome-headless-shell"));
  process.env.PATH = dir;
  delete process.env.CHROME;
  delete process.env.NO_SANDBOX;
  console.log(shell, Bun.spawnSync([shell, "--version"]).stdout.toString());
  await fixture();
  await dashboard();
} finally { rmSync(dir, { recursive: true }); }
