import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  inMemoryMasterKey,
  keychainMasterKey,
  MASTER_KEY_BYTES,
  REAL_KEYCHAIN_OPT_IN,
  realKeychainBlocked,
} from "../../../apps/cli/src/secrets.ts";














const SECRETS_MODULE = fileURLToPath(new URL("../../../apps/cli/src/secrets.ts", import.meta.url));

describe("the real Keychain is unreachable from a test run", () => {
  test("keychainMasterKey().get() refuses instead of shelling out to `security`", () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(() => keychainMasterKey().get()).toThrow(/refusing to read the real macOS Keychain/);
  });

  test("the refusal names the injectable alternative, which works", () => {
    expect(() => keychainMasterKey().get()).toThrow(/inMemoryMasterKey/);
    expect(inMemoryMasterKey().get().length).toBe(MASTER_KEY_BYTES);
  });

  test("realKeychainBlocked: blocked under a test runner, allowed for the real CLI, opt-out explicit", () => {
    expect(realKeychainBlocked({ NODE_ENV: "test" })).toBe(true);
    expect(realKeychainBlocked({})).toBe(false);
    expect(realKeychainBlocked({ NODE_ENV: "production" })).toBe(false);
    expect(realKeychainBlocked({ NODE_ENV: "test", [REAL_KEYCHAIN_OPT_IN]: "1" })).toBe(false);

    expect(realKeychainBlocked({ NODE_ENV: "test", [REAL_KEYCHAIN_OPT_IN]: "true" })).toBe(true);
  });
});

describe("real wiring, against a `security` stub (never the login keychain)", () => {
  test("reads the key back when present, and mints+stores one on a miss when asked to", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-keychain-wiring-"));
    const argvLog = join(dir, "argv.log");
    const stored = join(dir, "stored-key");



    const stub = join(dir, "security");
    writeFileSync(
      stub,
      [
        "#!/bin/sh",
        `echo "$@" >> "${argvLog}"`,
        'case "$1" in',
        `  find-generic-password) [ -f "${stored}" ] || exit 1; cat "${stored}"; exit 0 ;;`,
        `  add-generic-password) shift; while [ "$1" != "-w" ]; do shift; done; printf '%s' "$2" > "${stored}"; exit 0 ;;`,
        "esac",
        "exit 1",
      ].join("\n"),
    );
    chmodSync(stub, 0o755);

    const driver = join(dir, "driver.ts");
    writeFileSync(
      driver,
      [
        `import { keychainMasterKey } from ${JSON.stringify(SECRETS_MODULE)};`,




        `Object.defineProperty(process, "platform", { value: "darwin" });`,
        "const first = keychainMasterKey({ mintIfMissing: true }).get();",
        "const second = keychainMasterKey().get();",
        "console.log(JSON.stringify({ len: first.length, same: first.equals(second) }));",
      ].join("\n"),
    );

    const p = Bun.spawnSync([process.execPath, "run", driver], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        NODE_ENV: "test",
        [REAL_KEYCHAIN_OPT_IN]: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = new TextDecoder().decode(p.stdout).trim();
    const err = new TextDecoder().decode(p.stderr).trim();
    expect({ code: p.exitCode, err }).toEqual({ code: 0, err: "" });
    expect(JSON.parse(out)).toEqual({ len: MASTER_KEY_BYTES, same: true });



    const calls = readFileSync(argvLog, "utf8").trim().split("\n");
    expect(calls[0]).toContain("find-generic-password");
    expect(calls[1]).toContain("add-generic-password");
    expect(calls[2]).toContain("find-generic-password");
    for (const c of calls) expect(c).toContain("-s omnislash-master-key -a omnislash");


  }, 25_000);

  test("with the default options a miss is a named error and nothing is added (OB-1911)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-keychain-nomint-"));
    const argvLog = join(dir, "argv.log");

    const stub = join(dir, "security");
    writeFileSync(stub, ["#!/bin/sh", `echo "$@" >> "${argvLog}"`, "exit 44"].join("\n"));
    chmodSync(stub, 0o755);

    const driver = join(dir, "driver.ts");
    writeFileSync(
      driver,
      [
        `import { keychainMasterKey } from ${JSON.stringify(SECRETS_MODULE)};`,
        `Object.defineProperty(process, "platform", { value: "darwin" });`,
        "try { keychainMasterKey().get(); console.log('no-throw'); } catch (e) { console.log((e as Error).message); }",
      ].join("\n"),
    );

    const p = Bun.spawnSync([process.execPath, "run", driver], {
      cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, NODE_ENV: "test", [REAL_KEYCHAIN_OPT_IN]: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(p.exitCode).toBe(0);
    expect(new TextDecoder().decode(p.stdout)).toMatch(/master key is missing from the Keychain/);

    const calls = readFileSync(argvLog, "utf8").trim().split("\n");
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("find-generic-password");
    expect(calls.some((c) => c.includes("add-generic-password"))).toBe(false);
  }, 25_000);
});
