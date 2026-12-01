// Names imported by path from outside this repo. The consumer is omnibus
// ops/proxmox/omnislash-api/serve.ts (deployed as /opt/omnislash-api/serve.ts on CT 143), which loads
// them from OMNISLASH_DIR. knip cannot see that caller, so this test keeps the names used; if one is
// removed or renamed, this fails here instead of the deployed ob API crash-looping (OS-330).
import { describe, expect, test } from "bun:test";
import { getStore } from "../src/db/store.ts";
import { obApiForStore } from "../src/api/server.ts";
import { OB_API_PREFIX } from "../src/api/contract.ts";

describe("exports omnibus omnislash-api/serve.ts imports", () => {
  test("getStore, obApiForStore and OB_API_PREFIX keep their kinds", () => {
    expect(typeof getStore).toBe("function");
    expect(typeof obApiForStore).toBe("function");
    expect(typeof OB_API_PREFIX).toBe("string");
  });
});
