// Gmail over more than one Google account: a personal one (secret `google`) and named ones
// (secret `google-account-<name>`). Every test runs on a temp sqlite store with injected Google
// fixtures, so no test reaches the network or a live database.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { freshDb, freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { UsageError } from "../../../apps/cli/src/errors.ts";
import { getSecret, inMemoryMasterKey, setSecret } from "../../../apps/cli/src/secrets.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { gmailList, gmailSearch } from "../../../apps/cli/src/api/handlers.ts";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { STATE_TTL_MS, createGoogleStateStore } from "../../cli-sources/src/google-hosted.ts";
import { syncGmailAccounts } from "../../cli-sources/src/ingest/gmail.ts";
import { printSyncResult } from "../../cli-sources/src/commands/gmail.ts";
import { credsCheck } from "../../../apps/cli/src/api/handlers.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type {
  CalendarListResponse,
  GmailHistoryResponse,
  GmailListResponse,
  GmailMessage,
  GoogleClient,
} from "../../cli-sources/src/google.ts";

const INTEGRATION_PLUGINS = join(import.meta.dir, "../../../apps/cli/test/fixtures/integration-plugins.json");
const prevPluginsFile = process.env.OB_PLUGINS_FILE;
beforeAll(() => {
  process.env.OB_PLUGINS_FILE = INTEGRATION_PLUGINS;
});
afterAll(() => {
  if (prevPluginsFile === undefined) delete process.env.OB_PLUGINS_FILE;
  else process.env.OB_PLUGINS_FILE = prevPluginsFile;
});

const KEY = inMemoryMasterKey();
const TOKEN = "a-test-bearer-token-that-is-long-enough";
const ORIGIN = "http://api-host.local";
const CREDS = JSON.stringify({
  access_token: "personal-access",
  refresh_token: "personal-refresh",
  expiry: "2020-01-01T00:00:00.000Z",
  client_id: "stored-id.apps.googleusercontent.com",
  client_secret: "stored-client-secret",
});

function message(id: string, subject: string, ms: number): GmailMessage {
  return {
    id,
    threadId: `t-${id}`,
    internalDate: String(ms),
    snippet: subject,
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "alice@example.com" },
        { name: "To", value: "me@example.com" },
        { name: "Subject", value: subject },
      ],
      body: { data: Buffer.from("hello").toString("base64url") },
    },
  } as GmailMessage;
}

/** One account's mailbox: a backfill lists every message, then reads each one. */
class Mailbox implements GoogleClient {
  constructor(private readonly msgs: GmailMessage[], private readonly fail = false) {}
  gmailListMessages(): Promise<GmailListResponse> {
    if (this.fail) return Promise.reject(new Error("token refused"));
    return Promise.resolve({ messages: this.msgs.map((m) => ({ id: m.id, threadId: m.threadId! })) } as GmailListResponse);
  }
  gmailGetMessage(id: string): Promise<GmailMessage> {
    const m = this.msgs.find((x) => x.id === id);
    return m ? Promise.resolve(m) : Promise.reject(new Error(`no message ${id}`));
  }
  gmailHistoryList(): Promise<GmailHistoryResponse> {
    return Promise.resolve({ historyId: "100" });
  }
  gmailGetProfile(): Promise<{ historyId?: string }> {
    if (this.fail) return Promise.reject(new Error("token refused"));
    return Promise.resolve({ historyId: "100" });
  }
  calendarListEvents(): Promise<CalendarListResponse> {
    return Promise.resolve({ items: [] });
  }
}

async function twoAccounts(): Promise<{ store: Store; close: () => void }> {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  await setSecret(store, "google", CREDS, KEY.get());
  await setSecret(store, "google-account-work", CREDS, KEY.get());
  return { store, close: () => db.close() };
}

async function accountsOf(store: Store): Promise<Record<string, string>> {
  const rows = (await store.q
    .select({ id: store.t.emailMessage.id, account: store.t.emailMessage.account })
    .from(store.t.emailMessage)) as Array<{ id: string; account: string }>;
  return Object.fromEntries(rows.map((r) => [r.id, r.account]));
}

describe("gmail sync over every account", () => {
  test("a sync with no --account writes rows under both account names, each with its own cursor", async () => {
    const { store, close } = await twoAccounts();
    try {
      const boxes: Record<string, Mailbox> = {
        personal: new Mailbox([message("p1", "Home", 1_000)]),
        work: new Mailbox([message("w1", "Standup", 2_000)]),
      };
      const res = await syncGmailAccounts(store, { backfill: true }, (a) => boxes[a]!);
      expect(res.accounts.map((a) => a.account)).toEqual(["personal", "work"]);
      expect(res.ingested).toBe(2);
      expect(await accountsOf(store)).toEqual({ p1: "personal", w1: "work" });
    } finally {
      close();
    }
  });

  test("one failing account is reported for that account and the other still syncs", async () => {
    const { store, close } = await twoAccounts();
    try {
      const boxes: Record<string, Mailbox> = {
        personal: new Mailbox([], true),
        work: new Mailbox([message("w1", "Standup", 2_000)]),
      };
      const res = await syncGmailAccounts(store, { backfill: true }, (a) => boxes[a]!);
      expect(res.accounts[0]).toMatchObject({ account: "personal" });
      expect("error" in res.accounts[0]!).toBe(true);
      expect(res.accounts[1]).toMatchObject({ account: "work", ingested: 1 });
      expect(await accountsOf(store)).toEqual({ w1: "work" });
    } finally {
      close();
    }
  });

  test("an id that both accounts hold keeps the first account's row and counts as skipped", async () => {
    const { store, close } = await twoAccounts();
    try {
      const boxes: Record<string, Mailbox> = {
        personal: new Mailbox([message("same", "Personal copy", 1_000)]),
        work: new Mailbox([message("same", "Work copy", 2_000)]),
      };
      const res = await syncGmailAccounts(store, { backfill: true }, (a) => boxes[a]!);
      expect(res.accounts[1]).toMatchObject({ account: "work", ingested: 0, skipped: 1 });
      expect(await accountsOf(store)).toEqual({ same: "personal" });
    } finally {
      close();
    }
  });
});

describe("list and search show every account", () => {
  test("list shows both accounts; --account work shows only work", async () => {
    const { store, close } = await twoAccounts();
    try {
      const boxes: Record<string, Mailbox> = {
        personal: new Mailbox([message("p1", "Home", 1_000)]),
        work: new Mailbox([message("w1", "Standup", 2_000)]),
      };
      await syncGmailAccounts(store, { backfill: true }, (a) => boxes[a]!);
      const all = await gmailList(store, {});
      expect(all.hits.map((h) => [h.id, h.account]).sort((a, b) => a[0]!.localeCompare(b[0]!))).toEqual([["p1", "personal"], ["w1", "work"]]);
      const work = await gmailList(store, { account: "work" });
      expect(work.hits.map((h) => [h.id, h.account])).toEqual([["w1", "work"]]);
    } finally {
      close();
    }
  });

  test("an unknown account is a usage error that lists the accounts found and the sign-in command", async () => {
    const { store, close } = await twoAccounts();
    try {
      for (const run of [() => gmailList(store, { account: "nope" }), () => gmailSearch(store, { q: "x", account: "nope" })]) {
        const err = await run().then(
          () => null,
          (e: Error) => e,
        );
        expect(err).toBeInstanceOf(UsageError);
        expect(err?.message).toContain("accounts found: personal, work");
        expect(err?.message).toContain("ob google auth --account nope");
      }
    } finally {
      close();
    }
  });
});

describe("drafts and sends require --account", () => {
  const BASE = "https://ob.example.test";
  const runs: string[][] = [
    ["gmail", "draft", "--to", "a@x.com", "--subject", "s", "--body", "b"],
    ["gmail", "drafts"],
    ["gmail", "draft-edit", "d1", "--subject", "s"],
    ["gmail", "draft-delete", "d1", "--confirm"],
    ["gmail", "send-draft", "d1", "--confirm", "--hash", "0123456789ab"],
  ];
  for (const args of runs) {
    test(`${args[1]} without --account exits 2 and calls no API`, async () => {
      const calls: ApiRequest[] = [];
      const transport: ApiTransport = async (req) => {
        calls.push(req);
        return { status: 500, body: "{}" };
      };
      const r = await runCli(freshDbPath(), args, { api: { base: BASE, token: TOKEN, transport } });
      expect(r.code).toBe(2);
      expect(`${r.out}${r.err ?? ""}`).toContain("requires --account");
      expect(calls).toHaveLength(0);
    });
  }
});

/** A request with plain object headers, so they spread into the bearer header. */
type Init = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };

describe("hosted sign-in for a named account", () => {
  async function withApi(fn: (store: Store, call: (path: string, init?: Init) => Promise<Response>) => Promise<void>) {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    await setSecret(store, "google", CREDS, KEY.get());
    const api = createObApi({
      store: async () => store,
      token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
      secrets: { masterKey: KEY },
      googleHosted: {
        states: createGoogleStateStore(STATE_TTL_MS),
        exchange: async () => ({ access_token: "work-access", refresh_token: "work-refresh", expires_in: 3600 }),
      },
    });
    const call = (path: string, init: Init = {}) =>
      api(new Request(`${ORIGIN}${OB_API_PREFIX}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...init.headers } }));
    try {
      await fn(store, call);
    } finally {
      db.close();
    }
  }

  async function mint(call: (path: string, init?: Init) => Promise<Response>, account: string): Promise<string> {
    const res = await call("/google/auth-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account }),
    });
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    // The account rides in the state record, never in the consent URL.
    expect(url.search).not.toContain(account);
    return url.searchParams.get("state")!;
  }

  test("auth-url --account work stores the token into google-account-work through the state", async () => {
    await withApi(async (store, call) => {
      const state = await mint(call, "work");
      const res = await call(`/google/callback?state=${state}&code=the-code`);
      expect(res.status).toBe(200);
      const work = JSON.parse((await getSecret(store, "google-account-work", KEY.get()))!);
      expect(work.refresh_token).toBe("work-refresh");
      expect(work.client_id).toBe("stored-id.apps.googleusercontent.com");
      // The personal token is untouched.
      expect(await getSecret(store, "google", KEY.get())).toBe(CREDS);
    });
  });

  test("a state minted for one account cannot store into another", async () => {
    await withApi(async (store, call) => {
      const state = await mint(call, "work");
      // An account named on the callback URL is not read: the state decides where the token goes.
      const res = await call(`/google/callback?state=${state}&code=the-code&account=other`);
      expect(res.status).toBe(200);
      expect(await getSecret(store, "google-account-other", KEY.get())).toBeNull();
      expect(await getSecret(store, "google", KEY.get())).toBe(CREDS);
      expect(await getSecret(store, "google-account-work", KEY.get())).not.toBeNull();
      // The burned state cannot be replayed to store a second time.
      const again = await call(`/google/callback?state=${state}&code=the-code`);
      expect(again.status).not.toBe(200);
    });
  });
});

describe("legacy token file, named credential checks and older hosts", () => {
  test("a personal account still on the legacy token file syncs beside a named account", async () => {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    const dir = mkdtempSync(join(tmpdir(), "gmail-legacy-"));
    try {
      const path = join(dir, "token.json");
      writeFileSync(path, CREDS);
      await setConfig(db, "google_token_path", path);
      await setSecret(store, "google-account-work", CREDS, KEY.get());
      const boxes: Record<string, Mailbox> = {
        personal: new Mailbox([message("p1", "Home", 1_000)]),
        work: new Mailbox([message("w1", "Standup", 2_000)]),
      };
      const res = await syncGmailAccounts(store, { backfill: true }, (a) => boxes[a]!);
      expect(res.accounts.map((a) => a.account)).toEqual(["personal", "work"]);
      expect(await accountsOf(store)).toEqual({ p1: "personal", w1: "work" });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the API creds check accepts a named Google account", async () => {
    const { store, close } = await twoAccounts();
    try {
      const http = (() =>
        Promise.resolve(Response.json({ access_token: "fresh", expires_in: 3600 }))) as unknown as typeof fetch;
      const res = await credsCheck(store, { name: "google-account-work" }, { check: { http, masterKey: KEY } });
      expect(res.checks.map((c) => c.name)).toEqual(["google-account-work"]);
    } finally {
      close();
    }
  });

  test("a sync answer from an older host without accounts still prints its total line", () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => {
      lines.push(a.join(" "));
    };
    try {
      printSyncResult({ messages: 3, skipped: 1, ingested: 2, cursor: "9001" } as never, "human");
    } finally {
      console.log = log;
    }
    expect(lines.join("")).toContain("gmail sync: 3 fetched, 1 skipped, 2 new (cursor 9001)");
  });
});
