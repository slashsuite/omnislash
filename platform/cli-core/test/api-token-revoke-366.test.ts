// `ob api-token revoke <user>` lists the project secrets that user read, since a read secret stays known.
//
// The reads are real: alice's scoped token reads over the API (the project secrets route), which writes the
// `project_secret.read` events revoke then reads back from the same Postgres store.
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cmdApiToken } from "../../../apps/cli/src/commands/api-token.ts";
import { unreachableStore } from "../../../apps/cli/src/api/run.ts";
import { readTokensForEdit, type ScopedTokenEntry } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { inMemoryMasterKey } from "../../../apps/cli/src/secrets.ts";
import { resolveHelp } from "../../../apps/cli/src/cli.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { OB_API_SCOPABLE_FAMILIES } from "../../../apps/cli/src/api/contract.ts";
import { sha256Hex } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi, type Call } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(4);
// alice reaches both projects, so her reads can span two and pin the sort by project first.
const aliceBearer = "alice-scoped-token-0123456789abcdef0123456789ab";
const alice = { bearer: aliceBearer, entry: { user: "alice", sha256: sha256Hex(aliceBearer), projects: ["alpha", "beta"], families: [...OB_API_SCOPABLE_FAMILIES] } };
const bob = scopedUser("bob");

/** The file `ob api-token` edits, with the given entries, mode 0600. */
function tokensFile(entries: ScopedTokenEntry[]): { path: string; done: () => void } {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? process.cwd(), "ob-revoke-366-"));
  const path = join(dir, "tokens.json");
  writeFileSync(path, JSON.stringify(entries));
  chmodSync(path, 0o600);
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Runs `ob api-token <args>` against `path`, capturing stdout and stderr lines. */
async function revoke(path: string, store: unknown, user: string): Promise<{ out: string[]; err: string[] }> {
  const prev = process.env.OB_API_TOKENS_FILE;
  process.env.OB_API_TOKENS_FILE = path;
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const errWrite = process.stderr.write.bind(process.stderr);
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => (err.push(String(chunk).trimEnd()), true)) as typeof process.stderr.write;
  try {
    await cmdApiToken({ args: ["revoke", user], flags: {}, store } as never);
  } finally {
    console.log = log;
    process.stderr.write = errWrite;
    if (prev === undefined) delete process.env.OB_API_TOKENS_FILE;
    else process.env.OB_API_TOKENS_FILE = prev;
  }
  return { out, err };
}

const post = async (call: Call, token: string, path: string, body: unknown): Promise<void> => {
  const res = await call(path, { token, method: "POST", body });
  expect(res.status, `${path}: ${res.text}`).toBe(200);
};

describe("ob api-token revoke lists the project secrets the user read", () => {
  test(
    "alice's reads come back deduplicated and sorted under the rotate line, her writes and bad payloads are not; bob gets only revoked",
    async () => {
      await withScopedApi(
        [alice.entry, bob.entry],
        async ({ store, call }) => {
          const alpha = "/projects/alpha/secrets";
          const beta = "/projects/beta/secrets";
          for (const name of ["STRIPE_KEY", "DB_URL", "UNREAD"]) await post(call, ADMIN_TOKEN, `${alpha}/set`, { name, value: `v-${name}` });
          await post(call, ADMIN_TOKEN, `${beta}/set`, { name: "API_KEY", value: "v-beta" });
          await post(call, alice.bearer, `${alpha}/read`, { name: "STRIPE_KEY" });
          await post(call, alice.bearer, `${alpha}/read`, { name: "DB_URL" });
          await post(call, alice.bearer, `${alpha}/read`, { name: "STRIPE_KEY" });
          await post(call, alice.bearer, `${beta}/read`, { name: "API_KEY" });
          // Her own writes are project_secret events with her as actor, but not reads: never listed.
          await post(call, alice.bearer, `${alpha}/set`, { name: "ALICE_WROTE", value: "w" });
          await post(call, alice.bearer, `${alpha}/rotate`, { name: "UNREAD", value: "w2" });
          // Read events whose payload does not parse, or lacks a name, are skipped, never fatal.
          for (const payload of ["{not json", JSON.stringify({ project: "alpha" }), null]) {
            await store.q.insert(store.t.event).values({
              ts: new Date().toISOString(),
              source: "project_secret",
              type: "project_secret.read",
              item_id: null,
              actor: "alice",
              cause: null,
              payload,
            });
          }

          const file = tokensFile([alice.entry, bob.entry]);
          try {
            const a = await revoke(file.path, store, "alice");
            expect(a.out).toEqual(["revoked alice", "rotate these (read by alice, still known):", "  alpha/DB_URL", "  alpha/STRIPE_KEY", "  beta/API_KEY"]);
            expect(a.err).toEqual([]);
            expect(readTokensForEdit(file.path).map((e) => e.user)).toEqual(["bob"]);

            const b = await revoke(file.path, store, "bob");
            expect(b.out).toEqual(["revoked bob"]);
            expect(readTokensForEdit(file.path)).toEqual([]);
          } finally {
            file.done();
          }
        },
        { secrets: { masterKey: inMemoryMasterKey() } },
      );
    },
    BUDGET,
  );

  test("on an API client the token is still revoked and stderr says the list needs the API host", async () => {
    const file = tokensFile([alice.entry]);
    try {
      const r = await revoke(file.path, unreachableStore("api-token"), "alice");
      expect(r.out).toEqual(["revoked alice"]);
      expect(r.err).toEqual(["ob: cannot list the secrets 'alice' read: run ob api-token revoke on the API host"]);
      expect(readTokensForEdit(file.path)).toEqual([]);
    } finally {
      file.done();
    }
  });

  test("ob help api-token names the rotate list", () => {
    const help = resolveHelp(["api-token"]);
    expect("text" in help ? help.text : "").toContain("list the project secrets they read, to rotate");
  });
});
