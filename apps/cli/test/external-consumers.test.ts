// Names imported by path from outside this repo. Two omnibus consumers load them from ~/dev/omnislash
// (OMNISLASH_DIR):
// - ops/proxmox/omnislash-api/serve.ts (deployed as /opt/omnislash-api/serve.ts on CT 143) imports
//   getStore, obApiForStore and OB_API_PREFIX;
// - apps/cli/src/swap.ts and apps/cli/src/index.ts import run and flushStdout to hand the ob CLI over.
// knip cannot see those callers, so this test keeps the names used; if one is removed or renamed, this
// fails here instead of the deployed ob API crash-looping (OS-330) or the ob hand-over breaking (OS-331).
import { describe, expect, test } from "bun:test";
import { getStore } from "../src/db/store.ts";
import { obApiForStore } from "../src/api/server.ts";
import { OB_API_PREFIX } from "../src/api/contract.ts";
import { run } from "../src/cli.ts";
import { flushStdout } from "../src/output.ts";

describe("exports omnibus omnislash-api/serve.ts imports", () => {
  test("getStore, obApiForStore and OB_API_PREFIX keep their kinds", () => {
    expect(typeof getStore).toBe("function");
    expect(typeof obApiForStore).toBe("function");
    expect(typeof OB_API_PREFIX).toBe("string");
  });
});

describe("exports omnibus apps/cli swap.ts and index.ts import", () => {
  test("run and flushStdout stay functions", () => {
    expect(typeof run).toBe("function");
    expect(typeof flushStdout).toBe("function");
  });
});
