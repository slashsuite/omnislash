import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";









const SRC_ROOT = join(import.meta.dir, "../../../apps/cli/src");
const BANNED = "claude-sonnet-5";







const EXEMPT = new Set(["t3/dispatch.ts", "models-file.ts"]);

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...listFiles(full));
    } else if (stat.isFile()) {
      out.push(full);
    }
  }
  return out;
}

describe("model-selection strings use the `sonnet` alias, not a full model id (57)", () => {
  test("no non-test source file under apps/cli/src contains the literal claude-sonnet-5", () => {
    const offenders = listFiles(SRC_ROOT)
      .filter((f) => readFileSync(f, "utf8").includes(BANNED))
      .map((f) => f.slice(SRC_ROOT.length + 1))
      .filter((f) => !EXEMPT.has(f));
    expect(
      offenders,
      offenders.length
        ? `These files under apps/cli/src still contain the literal "${BANNED}"; switch model selection to the "sonnet" alias: ${offenders.join(", ")}`
        : "",
    ).toEqual([]);
  });

});
