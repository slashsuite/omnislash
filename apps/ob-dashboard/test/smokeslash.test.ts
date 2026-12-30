import { expect, test } from "bun:test";
import type { TestCase, TestResult } from "@playwright/test/reporter";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Observations, { allowed, isolated, verify } from "../e2e/smokeslash.ts";

test("only the fixture origin and its realtime socket are allowed", () => {
  const base = "http://127.0.0.1:4321";
  expect(allowed(base + "/focus", 4321)).toBe(true);
  expect(allowed("ws://127.0.0.1:4321/ws", 4321)).toBe(true);
  for (const url of ["https://example.test", "wss://example.test", "http://127.0.0.1:4322",
    "http://127.0.0.1:4321@example.test", "http://user@127.0.0.1:4321", "file:///etc/hosts"]) {
    expect(allowed(url, 4321)).toBe(false);
  }
});

test("the dedicated config refuses a direct launch without an isolated home", async () => {
  await expect(import("../e2e/smokeslash.config.ts")).rejects.toThrow("Use the smokeslash task");
});

test("a setup error removes the private store and the next run starts clean", async () => {
  let previous = "";
  await expect(isolated(async env => {
    previous = env.TMPDIR!;
    expect(env.HOME).toBe(previous);
    expect(Object.keys(env).sort()).toEqual([
      "HOME", "OB_DASHBOARD_E2E_PORT", "OB_SMOKESLASH_ROOT", "PATH", "PLAYWRIGHT_BROWSERS_PATH", "TMPDIR",
    ]);
    writeFileSync(join(previous, "ob.sqlite"), "synthetic");
    throw new Error("setup_failed");
  })).rejects.toThrow("setup_failed");
  expect(existsSync(previous)).toBe(false);
  const next = await isolated(async env => {
    expect(existsSync(join(env.TMPDIR!, "ob.sqlite"))).toBe(false);
    return env.TMPDIR!;
  });
  expect(next).not.toBe(previous);
  expect(existsSync(next)).toBe(false);
});

test("a private content failure, missing observations and a thrown adapter fail closed without raw errors", async () => {
  await isolated(async env => {
    const root = env.TMPDIR!;
    const missing = await verify(root);
    expect(missing.exitCode).toBe(1);
    expect(missing.report.counts.missing).toBe(6);
    const reporter = new Observations({ root });
    const raw = "secret-cookie and private page text";
    reporter.onTestEnd(
      { parent: { project: () => ({ name: "phone" }) }, title: "wrong-viewer" } as TestCase,
      { status: "failed", steps: [{ category: "expect", error: { message: raw } }] } as TestResult,
    );
    expect(readFileSync(join(root, "phone-wrong-viewer"), "utf8")).toBe("failed");
    reporter.onTestEnd(
      { parent: { project: () => ({ name: "desktop" }) }, title: "wrong-viewer" } as TestCase,
      { status: "timedOut" } as TestResult,
    );
    mkdirSync(join(root, "desktop-focus"));
    const { report, output, exitCode } = await verify(root);
    expect(exitCode).toBe(1);
    expect(report.counts).toMatchObject({ required: 6, missing: 3, failed: 3 });
    expect(output).toContain("isolation_violation");
    for (const id of ["desktop-wrong-viewer", "desktop-focus"]) {
      expect(report.checks.find(check => check.id === id)?.reasonCode).toBe("check_execution_error");
    }
    expect(output).toContain("missing_check_result");
    expect(output).not.toContain(raw);
    expect(output).not.toContain(root);
  });
});
