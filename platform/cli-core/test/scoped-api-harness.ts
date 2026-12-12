// The ob API over a REAL Postgres store with an admin token and a set of scoped tokens, for the tests of what
// a team server serves and who a write is recorded as. The same harness shape api-scoped-token-179 uses.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi, type ObApiDeps } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX, OB_API_SCOPABLE_FAMILIES } from "../../../apps/cli/src/api/contract.ts";
import { loadScopedTokens, sha256Hex, type ScopedTokenEntry } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { registerTestProject } from "../../../apps/cli/test/helpers.ts";

export const ADMIN_TOKEN = "an-admin-bearer-token-that-is-long-enough";

/** A scoped token for `user` on project alpha with every scopable family, and its bearer. */
export function scopedUser(user: string): { bearer: string; entry: ScopedTokenEntry } {
  const bearer = `${user}-scoped-token-0123456789abcdef0123456789ab`;
  return { bearer, entry: { user, sha256: sha256Hex(bearer), projects: ["alpha"], families: [...OB_API_SCOPABLE_FAMILIES] } };
}

export interface Answer {
  status: number;
  body: any;
  text: string;
}

/** One request. `token` null sends no bearer. */
export type Call = (path: string, opts: { token: string | null; method?: string; body?: unknown }) => Promise<Answer>;

/** Projects alpha and beta exist; `call` reaches the API with whichever token it is given. */
export async function withScopedApi(
  entries: ScopedTokenEntry[],
  fn: (f: { store: Store; call: Call; api: (req: Request) => Promise<Response> }) => Promise<void>,
  /** Extra server seams (a master key, a clock), laid over the store and tokens this harness sets. */
  deps: Partial<Omit<ObApiDeps, "store" | "token" | "scopedTokens">> = {},
): Promise<void> {
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? process.cwd(), "ob-scoped-api-"));
  const tokens = join(scratch, "tokens.json");
  writeFileSync(tokens, JSON.stringify(entries));
  chmodSync(tokens, 0o600);
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const api = createObApi({
    ...deps,
    store: async () => store,
    token: () => ({ token: ADMIN_TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
    scopedTokens: () => loadScopedTokens(tokens),
  });
  const call: Call = async (path, opts) => {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const res = await api(
      new Request(`http://api-host.local${OB_API_PREFIX}${path}`, {
        method: opts.method ?? "GET",
        headers,
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      }),
    );
    const text = await res.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { html: true };
    }
    return { status: res.status, body, text };
  };
  try {
    await registerTestProject(store, { name: "alpha", kind: "side" });
    await registerTestProject(store, { name: "beta", kind: "side" });
    await fn({ store, call, api });
  } finally {
    await store.close();
    await lease.release();
    rmSync(scratch, { recursive: true, force: true });
  }
}
