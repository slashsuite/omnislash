import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnBudget } from "./helpers.ts";

















const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

async function ob(env: Record<string, string>, args: string[], stdin?: string, readDelayMs = 0) {
  const proc = Bun.spawn([process.execPath, ENTRY, ...args], {
    env: { ...process.env, ...env },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (readDelayMs > 0) await Bun.sleep(readDelayMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  return { out: Buffer.from(out), err, code };
}

describe("ob secret get into a pipe (OB-1829)", () => {
  test("a 4 MB value arrives whole through a slow pipe reader, same hash, exit 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-1829-"));
    try {
      const keyFile = join(dir, "master.key");
      writeFileSync(keyFile, randomBytes(32).toString("base64"));
      chmodSync(keyFile, 0o600);
      const env = {
        OMNISLASH_DB: join(dir, "t.sqlite"),
        OMNISLASH_DB_CREATE: "1",
        OMNISLASH_STORE: "sqlite",
        OMNISLASH_MASTER_KEY_FILE: keyFile,
        OMNISLASH_API: "",
        OMNISLASH_API_URL_FILE: join(dir, "no-api-url"),
        OMNISLASH_DISABLE_FRONTIER: "1",
      };

      const value = randomBytes(3_000_000).toString("base64");
      expect(value.length).toBe(4_000_000);

      const set = await ob(env, ["secret", "set", "big"], value);
      expect(set.code).toBe(0);

      const got = await ob(env, ["secret", "get", "big"], undefined, 500);
      expect(got.code).toBe(0);
      expect(got.err).toBe("");
      expect(got.out.length).toBe(value.length + 1);
      const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
      expect(sha(got.out.subarray(0, value.length))).toBe(sha(value));
      expect(got.out.at(-1)).toBe(0x0a);


      const missing = await ob(env, ["secret", "get", "nope"]);
      expect(missing.code).toBe(1);
      expect(missing.out.length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, spawnBudget(3));
});
