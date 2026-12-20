import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  let suppress = false;
  const server = Bun.serve({ ...host, ...handler, fetch(req, srv) {
    if (suppress && new URL(req.url).pathname.endsWith(".js")) {
      return new Response("", { headers: { "Content-Type": "text/javascript" } });
    }
    return handler.fetch(req, srv);
  } });
  try {
    for (const [mode, exit, result] of [
      ["healthy", 0, "pass"], ["broken", 2, "fail"], ["missing", 1, "error"],
    ] as const) {
      suppress = mode === "broken";
      const child = Bun.spawn([process.execPath, "smoke/run.ts", "--origin", server.url.origin, "--test-store", path,
        "--expect-sha", process.env.BUILD_COMMIT!, "--time-limit", "15s"], {
        env: { ...process.env, XDG_STATE_HOME: dir, PATH: mode === "missing" ? "" : dir }, stdout: "pipe",
      });
      const output = await new Response(child.stdout).text();
      assert(!/jasper_session|[a-f0-9]{64}|\?/.test(output));
      console.log(mode, output);
      assert.equal((await store.q.select().from(store.t.signinSession)).length, 0);
      assert.equal(await child.exited, exit);
      const report = JSON.parse(output);
      assert.equal(report.result, result);
      if (suppress) assert(report.violations.some(({ name }: { name: string }) => name === "jasperHydrates"));
      if (mode === "missing") assert.equal(report.failed_step, "bombadil");
      console.log(mode, "no sessions remain");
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
