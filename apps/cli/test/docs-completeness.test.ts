import { describe, expect, test } from "bun:test";
import { HANDLERS } from "../src/cli.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";












const IGNORE = new Set<string>([

]);

const README = readFileSync(join(import.meta.dir, "..", "docs", "commands.md"), "utf8");

function documentedIn(haystack: string, command: string): boolean {
  const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(haystack);
}

describe("CLI docs completeness (136)", () => {
  const commands = Object.keys(HANDLERS).filter((c) => !IGNORE.has(c));

  test("every HANDLERS command is documented in the CLI docs", () => {
    const missing = commands.filter((c) => !documentedIn(README, c));
    expect(
      missing,
      missing.length
        ? `These HANDLERS commands are missing from the CLI docs (apps/cli/docs/commands.md): ${missing.join(", ")}. Document them there (or, if intentionally undocumented, add to IGNORE in this test with a comment).`
        : "",
    ).toEqual([]);
  });
});
