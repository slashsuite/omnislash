import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { binary, browserArgs, checkBuild, identity, lock, production, target, verdict, version } from "../smoke/runner.ts";

const sha = "a".repeat(40);
const loopback = "http://127.0.0.1:5001";
test("only the production host or loopback with an explicit store can receive a session", () => {
  expect(target(production).origin).toBe(production);
  expect(target(loopback, "test.db").origin).toBe(loopback);
  expect(() => target(loopback)).toThrow();
  expect(() => target(loopback, "")).toThrow();
  expect(() => target(production, "test.db")).toThrow();
  expect(() => target("https://example.com")).toThrow();
  expect(() => target(loopback + "@example.com", "test.db")).toThrow();
  expect(() => identity(" ")).toThrow();
  expect(identity(" example.com ")).toMatchObject({ hd: "example.com", email: "jasper-smoke@example.com" });
});

test("requires a full matching revision on a direct 200 response", async () => {
  const page = () => new Response(`<head><meta name="build-commit" content="${sha}"></head>`);
  await checkBuild(page(), sha);
  await expect(checkBuild(page(), sha.slice(0, 8))).rejects.toThrow();
  await expect(checkBuild(page(), "b".repeat(40))).rejects.toThrow();
  await expect(checkBuild(Response.redirect(production), sha)).rejects.toThrow();
  await expect(checkBuild(new Response(""), sha)).rejects.toThrow();
});

test("the spec types match the pin and a substituted executable is refused", async () => {
  expect(pkg.devDependencies["@antithesishq/bombadil"]).toBe(version);
  await expect(binary(import.meta.path)).rejects.toThrow("checksum");
});

test("a live lock excludes another run and a stale PID does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  try {
    const release = lock(dir);
    try { expect(() => lock(dir)).toThrow(); } finally { release(); }
    lock(dir)();
  } finally { rmSync(dir, { recursive: true }); }
});

function state(name: string, value = true, violation?: string) {
  return JSON.stringify({ metadata: { action: { Custom: { name: "journey:" + name } },
    snapshots: [{ name: name + "Done", value }], violations: violation ? [{ name: violation }] : [] } });
}
const both = state("home") + "\n" + state("steering");
test("requires action and completion evidence even on a successful exit", () => {
  expect(verdict(0, both).result).toBe("pass");
  expect(verdict(0, state("home")).failed_step).toBe("steering");
  expect(verdict(0, state("home", false) + "\n" + state("steering")).result).toBe("fail");
  expect(verdict(0, both.replace("journey:home", "Reload")).result).toBe("fail");
  expect(verdict(2, both + "\n" + state("home", true, "stayedSignedIn"))).toMatchObject({
    result: "fail", failed_step: "stayedSignedIn",
  });
  expect(verdict(1, both).result).toBe("error");
  expect(verdict(0).result).toBe("error");
  expect(verdict(0, "\n").result).toBe("error");
});

test("only known property names survive in reports", () => {
  const raw = "jasper_session=secret https://example.com/path?token=secret";
  const json = JSON.stringify(verdict(2, state("home", true, raw)));
  expect(json).not.toMatch(/jasper_session|secret|https|\?/);
});

test("Jasper selects the sandboxed shell and distinguishes launch errors from hydration failures", () => {
  expect(browserArgs).toEqual(["--headless", "--chrome-variant", "headless-shell"]);
  expect(verdict(1)).toMatchObject({ result: "error", failed_step: "bombadil" });
  expect(verdict(2, state("home", false, "jasperHydrates"))).toMatchObject({
    result: "fail", failed_step: "jasperHydrates",
  });
});

test("journey proof binds ordered browser evidence to the persisted run and rejects replay", () => {
  const run = { runId: crypto.randomUUID(), saved: "TEST-12" };
  const steps = ["testHome", "form", "save", "intake", "projects", "scoping", "gate", "testSteering"];
  const lines = steps.map(done => JSON.stringify({ metadata: {
    action: { Custom: { name: "journey:" + done } }, violations: [],
    snapshots: [{ name: "testPage", value: { done, key: run.saved, title: "Synthetic label request " + run.runId, redirected: false } }],
  } }));
  const trace = lines.join("\n");
  expect(verdict(0, trace, run).result).toBe("pass");
  for (const saved of [null, "TEST-13"]) expect(verdict(0, trace, { ...run, saved }).result).toBe("fail");
  expect(verdict(0, trace, { ...run, runId: crypto.randomUUID() }).result).toBe("fail");
  expect(verdict(0, trace.replace('"redirected":false', '"redirected":true'), run).result).toBe("fail");
  expect(verdict(0, trace + "\n" + lines[2], run).result).toBe("fail");
  for (const line of lines) expect(verdict(0, trace.replace(line, ""), run).result).toBe("fail");
});
