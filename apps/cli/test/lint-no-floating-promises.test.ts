import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";









const fixtures = join(import.meta.dir, "fixtures");
const root = join(import.meta.dir, "../../..");
const rootConfig = join(root, ".oxlintrc.json");

const bin = join(root, "node_modules/.bin");

describe("no-floating-promises", () => {
  test(
    "a bare addTags(db, id, tags) fails typescript/no-floating-promises",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "lint-floating-"));
      try {
        const config = JSON.parse(readFileSync(rootConfig, "utf8")) as Record<string, unknown>;
        delete config.ignorePatterns;
        writeFileSync(join(dir, ".oxlintrc.json"), JSON.stringify(config));
        copyFileSync(join(fixtures, "tsconfig.lint.json"), join(dir, "tsconfig.json"));
        copyFileSync(join(fixtures, "no-floating-promises.ts"), join(dir, "no-floating-promises.ts"));
        const run = Bun.spawnSync(
          [join(bin, "oxlint"), "--type-aware", "-c", ".oxlintrc.json", "no-floating-promises.ts"],
          { cwd: dir, stdout: "pipe", stderr: "pipe", env: { ...process.env, OXLINT_TSGOLINT_PATH: join(bin, "tsgolint") } },
        );
        const out = `${run.stdout.toString()}${run.stderr.toString()}`;
        expect(out, `expected no-floating-promises on the fixture, got:\n${out}`).toContain("(no-floating-promises)");
        expect(run.exitCode).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );
});
