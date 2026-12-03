import { describe, expect, test } from "bun:test";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { runCredentialCheck } from "../../../apps/cli/src/credentials.ts";
import { inMemoryMasterKey, setSecret } from "../../../apps/cli/src/secrets.ts";

// ob 1656. The OpenCode Zen key pays for jev, and an expired key failed it silently (1618). The check is
// exercised through the `http` seam only: no live network, no real key. Zen has no balance endpoint, so its
// check proves the key.

const KEY = inMemoryMasterKey();
const ZEN_KEY = "oc_zen_THIS_MUST_NEVER_BE_RENDERED_1656_9876543210";

async function seeded(secrets: Record<string, string>) {
  const store = sqliteStoreFor(freshDb());
  for (const [name, value] of Object.entries(secrets)) await setSecret(store, name, value, KEY.get());
  return store;
}

function fakeHttp(status: number, body: unknown, seen: Request[] = []) {
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(new Request(String(input), init));
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { http, seen };
}

describe("opencode-zen: the key only, and it says so (ob 1656)", () => {
  test("a good key is ok, lists models once with a GET, and states that the balance is not checked", async () => {
    const store = await seeded({ "opencode-zen": ZEN_KEY });
    const { http, seen } = fakeHttp(200, { object: "list", data: [] });
    const row = await runCredentialCheck(store, "opencode-zen", { http, masterKey: KEY });
    expect(row.ok).toBe(true);
    expect(row.detail).toContain("no balance endpoint");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("GET");
    expect(seen[0]!.url).toBe("https://opencode.ai/zen/v1/models");
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${ZEN_KEY}`);
  });
});
