import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../cli/src/db.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { checkPaths, sessions } from "../e2e/compare.ts";

function world(port?: string) {
  const env = { ...process.env };
  delete env.OB_DASHBOARD_E2E_PORT;
  if (port !== undefined) env.OB_DASHBOARD_E2E_PORT = port;
  return Bun.spawnSync(["bun", "-e", 'import { PORT, E2E_DIR } from "./e2e/world.ts"; console.log(PORT, E2E_DIR)'],
    { cwd: join(import.meta.dir, ".."), env });
}

test("the default browser port selects its own store", () => {
  expect(world().stdout.toString()).toMatch(/^5197 .*ob-dashboard-e2e-5197\n$/);
});

test("the configured port moves the store too", () => {
  expect(world("5297").stdout.toString()).toMatch(/^5297 .*ob-dashboard-e2e-5297\n$/);
});

test("invalid port values stop the runner", () => {
  for (const port of ["", "1023", "65536", "5197.5", "5e3", "bad"]) {
    const result = world(port);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("whole number from 1024 to 65535");
  }
});

test("missing store is refused before opening SQLite", () => {
  expect(() => checkPaths(join(import.meta.dir, "missing.sqlite"), tmpdir())).toThrow("--store");
});

test("private output cannot go into the worktree, even through a symlink", () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-test-"));
  try {
    symlinkSync(import.meta.dir, join(dir, "link"));
    for (const parent of [import.meta.dir, join(dir, "link")])
      expect(() => checkPaths(import.meta.path, join(parent, "new"))).toThrow("outside");
    expect(() => checkPaths(import.meta.path, dir)).toThrow("empty");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("unknown sign-in person cannot be created by --as", async () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-test-"));
  try {
    const store = sqliteStoreFor(openDb(join(dir, "test.sqlite"), { create: true, deliberateSqlite: true }));
    try {
      await expect(sessions(store, "absent@example.test")).rejects.toThrow("--as");
    } finally {
      await store.close();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
