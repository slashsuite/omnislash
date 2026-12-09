// The ob API's voice-note transcription: POST /whatsapp/transcribe runs the STT on this host, stores the
// transcript on the message and answers {ok, transcript} or {ok:false, reason}. Real Postgres, a local fake bridge
// on loopback and a stub engine; nothing reaches WhatsApp or a cloud STT.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { freshPgStore } from "../../../apps/cli/test/pg/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { apiTimeoutFor, OB_API_PREFIX, OB_API_ROUTES } from "../../../apps/cli/src/api/contract.ts";
import type { SttEngine } from "../../cli-whatsapp/src/whatsapp/transcribe.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";
import { scopedUser, withScopedApi } from "./scoped-api-harness.ts";
import { STATUS_JID } from "../../cli-whatsapp/src/whatsapp/status.ts";
import { existsSync, readdirSync } from "node:fs";

const TOKEN = "a-test-bearer-token-that-is-long-enough";
const BRIDGE_TOKEN = "bridge-secret-token-QQQ-never-leaves";
const ALICE = "27000000003@s.whatsapp.net";

const dir = mkdtempSync(join(tmpdir(), "ob-api-wa-stt-"));
const tokenPath = join(dir, "bridge-token");
writeFileSync(tokenPath, BRIDGE_TOKEN + "\n");

let download: () => Response = () => new Response("unset", { status: 500 });
let bridgeCalls = 0;
let server: ReturnType<typeof Bun.serve>;
let bridgeUrl = "";
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${BRIDGE_TOKEN}`) return new Response("no", { status: 401 });
      if (new URL(req.url).pathname === "/api/download") {
        bridgeCalls++;
        return download();
      }
      return new Response("?", { status: 404 });
    },
  });
  bridgeUrl = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

function downloadOk(bytes = "OGG-OPUS", filename = "voice.ogg") {
  const p = join(dir, `dl-${crypto.randomUUID()}`);
  writeFileSync(p, bytes);
  return () => Response.json({ success: true, path: p, filename });
}

/** A stub engine that counts its runs. */
function stub(answer: () => Promise<{ ok: true; text: string } | { ok: false; reason: string }>, available: SttEngine["available"] = () => ({ ok: true })) {
  const engine = { runs: 0, available, async transcribe() { engine.runs++; return answer(); } };
  return engine;
}

async function post(store: Store, o: { id: string; media?: string | null; content?: string }) {
  const ts = new Date(Date.now() - 60_000).toISOString();
  await store.q.insert(store.t.whatsappMessage).values({
    id: o.id, chat_jid: ALICE, chat_name: "Alice", sender_jid: ALICE, content: o.content ?? null,
    ts, is_from_me: 0, media_type: o.media ?? null, created_at: ts,
  });
}

async function storedTranscript(store: Store, id: string): Promise<string | null> {
  const rows = (await store.q
    .select({ t: store.t.whatsappMessage.transcript })
    .from(store.t.whatsappMessage)
    .where(and(eq(store.t.whatsappMessage.chat_jid, ALICE), eq(store.t.whatsappMessage.id, id)))) as Array<{ t: string | null }>;
  return rows[0]?.t ?? null;
}

type Reply = { status: number; text: string; headers: Headers; body: any };
type Call = (method: string, path: string, opts?: { token?: string | null; body?: unknown }) => Promise<Reply>;

async function withApi(engine: SttEngine | undefined, fn: (ctx: { store: Store; call: Call; cache: string }) => Promise<void>) {
  const lease = await freshPgStore();
  const store = lease.store;
  const cache = mkdtempSync(join(dir, "cache-"));
  await setConfig(store, "whatsapp_contacts_db_path", "/nonexistent/does/not/exist/whatsapp.db");
  await setConfig(store, "whatsapp_bridge_url", bridgeUrl);
  await setConfig(store, "whatsapp_bridge_token_path", tokenPath);
  await setConfig(store, "whatsapp_media_cache_dir", join(cache, "media"));
  const api = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }),
    ...(engine && { whatsappTranscribe: { engine } }),
  });
  const call: Call = async (method, path, opts = {}) => {
    const token = opts.token === undefined ? TOKEN : opts.token;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token !== null) headers.authorization = `Bearer ${token}`;
    const res = await api(
      new Request(`http://api-host.local${OB_API_PREFIX}${path}`, {
        method,
        headers,
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }),
    );
    const text = await res.text();
    let body: any = null;
    if ((res.headers.get("content-type") ?? "").startsWith("application/json")) body = JSON.parse(text);
    return { status: res.status, text, headers: res.headers, body };
  };
  try {
    await fn({ store, call, cache });
  } finally {
    await lease.release();
  }
}

function expectNoBridgeSecrets(r: Reply) {
  const all = [r.text, ...[...r.headers.entries()].map(([k, v]) => `${k}: ${v}`)].join("\n");
  expect(all).not.toContain(BRIDGE_TOKEN);
  expect(all).not.toContain(bridgeUrl);
}

const transcribe = (call: Call, id: string, opts: { token?: string | null } = {}) =>
  call("POST", "/whatsapp/transcribe", { ...opts, body: { chat_jid: ALICE, id } });

describe("contract and docs", () => {
  test("a whatsapp-family POST with no scope, a slow route, and documented", () => {
    const entry = OB_API_ROUTES.find((r) => r.path === "/whatsapp/transcribe" && r.method === "POST");
    expect(entry?.family).toBe("whatsapp");
    expect(entry && "scoped" in entry).toBe(false);
    expect(apiTimeoutFor("/whatsapp/transcribe", 1000)).toBeGreaterThan(1000);
    expect(cliDocs()).toContain(`${OB_API_PREFIX}/whatsapp/transcribe`);
  });
});

describe("POST /whatsapp/transcribe", () => {
  test("a voice note is transcribed, stored, shown in the thread, and not run again", async () => {
    const engine = stub(async () => ({ ok: true, text: "hello from a voice note" }));
    await withApi(engine, async ({ store, call }) => {
      await post(store, { id: "v1", media: "audio" });
      download = downloadOk();
      bridgeCalls = 0;
      const r = await transcribe(call, "v1");
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, transcript: "hello from a voice note" });
      expect(await storedTranscript(store, "v1")).toBe("hello from a voice note");
      expect(bridgeCalls).toBe(1);

      const again = await transcribe(call, "v1");
      expect(again.body).toEqual({ ok: true, transcript: "hello from a voice note" });
      expect(engine.runs).toBe(1);
      expect(bridgeCalls).toBe(1);

      const thread = await call("GET", `/whatsapp/thread?chat_jid=${encodeURIComponent(ALICE)}`);
      expect(thread.body.items.find((i: any) => i.id === "v1")?.transcript).toBe("hello from a voice note");
    });
  });

  test("a Status voice note from someone who is not a favourite is transcribed but its audio is not kept", async () => {
    const engine = stub(async () => ({ ok: true, text: "status words" }));
    await withApi(engine, async ({ store, call, cache }) => {
      const ts = new Date(Date.now() - 60_000).toISOString();
      await store.q.insert(store.t.whatsappMessage).values({
        id: "s1", chat_jid: STATUS_JID, chat_name: "Status", sender_jid: ALICE, content: null,
        ts, is_from_me: 0, media_type: "audio", created_at: ts,
      });
      download = downloadOk();
      const r = await call("POST", "/whatsapp/transcribe", { body: { chat_jid: STATUS_JID, id: "s1" } });
      expect(r.body).toEqual({ ok: true, transcript: "status words" });
      const media = join(cache, "media");
      expect(existsSync(media) ? readdirSync(media, { recursive: true }).length : 0).toBe(0);
    });
  });

  test("not a voice note and an unknown id are each ok:false with a reason", async () => {
    const engine = stub(async () => ({ ok: true, text: "never" }));
    await withApi(engine, async ({ store, call }) => {
      await post(store, { id: "img", media: "image" });
      const img = await transcribe(call, "img");
      expect(img.status).toBe(200);
      expect(img.body.ok).toBe(false);
      expect(img.body.reason).toContain("not a voice note");
      expectNoBridgeSecrets(img);
      const nope = await transcribe(call, "nope");
      expect(nope.status).toBe(200);
      expect(nope.body.ok).toBe(false);
      expect(nope.body.reason).toContain("nope");
      expectNoBridgeSecrets(nope);
      expect(engine.runs).toBe(0);
    });
  });

  test("an engine that is not available is ok:false and stores nothing", async () => {
    const engine = stub(async () => ({ ok: true, text: "never" }), () => ({ ok: false, reason: "transcription unavailable: whisper not found" }));
    await withApi(engine, async ({ store, call }) => {
      await post(store, { id: "v2", media: "audio" });
      bridgeCalls = 0;
      const r = await transcribe(call, "v2");
      expect(r.body).toEqual({ ok: false, reason: "transcription unavailable: whisper not found" });
      expect(await storedTranscript(store, "v2")).toBeNull();
      expect(bridgeCalls).toBe(0);
      expectNoBridgeSecrets(r);
    });
  });

  test("a failed engine stores nothing, and a non-AppError fault gets the fixed reason", async () => {
    const failing = stub(async () => ({ ok: false, reason: "transcription failed (whisper exited 1)" }));
    await withApi(failing, async ({ store, call }) => {
      await post(store, { id: "v3", media: "audio" });
      download = downloadOk();
      const r = await transcribe(call, "v3");
      expect(r.body).toEqual({ ok: false, reason: "transcription failed (whisper exited 1)" });
      expect(await storedTranscript(store, "v3")).toBeNull();
      expectNoBridgeSecrets(r);
    });
    const throwing = stub(async () => {
      throw new Error(`boom at ${bridgeUrl}`);
    });
    await withApi(throwing, async ({ store, call }) => {
      await post(store, { id: "v4", media: "audio" });
      download = downloadOk();
      const r = await transcribe(call, "v4");
      expect(r.body).toEqual({ ok: false, reason: "transcription failed" });
      expectNoBridgeSecrets(r);
      // A bridge that is not listening: fetch throws a plain error naming the address.
      await post(store, { id: "v5", media: "audio" });
      await setConfig(store, "whatsapp_bridge_url", "http://127.0.0.1:1");
      const down = await transcribe(call, "v5");
      expect(down.body.ok).toBe(false);
      expect(down.text).not.toContain("127.0.0.1:1");
      expectNoBridgeSecrets(down);
    });
  });

  test("403 for a scoped token", async () => {
    const erin = scopedUser("erin");
    await withScopedApi([erin.entry], async ({ call }) => {
      const r = await call("/whatsapp/transcribe", { token: erin.bearer, method: "POST", body: { chat_jid: ALICE, id: "v1" } });
      expect(r.status).toBe(403);
    });
  });

  test("401 without a token, 400 on a missing field", async () => {
    await withApi(stub(async () => ({ ok: true, text: "x" })), async ({ call }) => {
      expect((await transcribe(call, "v1", { token: null })).status).toBe(401);
      expect((await call("POST", "/whatsapp/transcribe", { body: { chat_jid: ALICE } })).status).toBe(400);
      expect((await call("POST", "/whatsapp/transcribe", { body: { id: "v1" } })).status).toBe(400);
    });
  });
});
