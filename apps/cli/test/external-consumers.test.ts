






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
