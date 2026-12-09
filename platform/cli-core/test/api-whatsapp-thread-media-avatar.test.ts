// The ob API's WhatsApp thread, media and avatar reads: one chat's thread page as JSON, a message's media
// bytes and a profile picture's bytes, behind the API token and refused on a team server. Real Postgres, a
// local fake bridge on loopback; nothing reaches WhatsApp.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { freshPgStore } from "../../../apps/cli/test/pg/store.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { OB_API_PREFIX, OB_API_ROUTES } from "../../../apps/cli/src/api/contract.ts";
import { planSweep } from "../../../apps/cli/src/api/route-sweep.ts";
import { setChatFavorite } from "../../cli-whatsapp/src/whatsapp/prefs.ts";
import { STATUS_JID } from "../../cli-whatsapp/src/whatsapp/status.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";

const TOKEN = "a-test-bearer-token-that-is-long-enough";
const BRIDGE_TOKEN = "bridge-secret-token-QQQ-never-leaves";
const README = cliDocs();
const ALICE = "27000000003@s.whatsapp.net";
const BOB = "27000000004@s.whatsapp.net";
const ROUTES = ["/whatsapp/thread", "/whatsapp/media", "/whatsapp/avatar"];

const dir = mkdtempSync(join(tmpdir(), "ob-api-wa-bytes-"));
const tokenPath = join(dir, "bridge-token");
writeFileSync(tokenPath, BRIDGE_TOKEN + "\n");

/** What the fake bridge answers; each test sets it. */
let bridge: { download: () => Response; avatar: () => Response } = {
  download: () => new Response("unset", { status: 500 }),
  avatar: () => new Response("unset", { status: 500 }),
};
let server: ReturnType<typeof Bun.serve>;
let bridgeUrl = "";
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${BRIDGE_TOKEN}`) return new Response("no", { status: 401 });
      const p = new URL(req.url).pathname;
      if (p === "/api/download") return bridge.download();
      if (p === "/api/avatar") return bridge.avatar();
      return new Response("?", { status: 404 });
    },
  });
  bridgeUrl = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

async function post(store: Store, o: { id: string; chat: string; sender: string; ts: string; media?: string | null; content?: string }) {
  await store.q.insert(store.t.whatsappMessage).values({
    id: o.id,
    chat_jid: o.chat,
    chat_name: o.id,
    sender_jid: o.sender,
    content: o.content ?? null,
    ts: o.ts,
    is_from_me: 0,
    media_type: o.media ?? null,
    created_at: o.ts,
  });
}

type Reply = { status: number; text: string; headers: Headers; body: any };
type Call = (path: string, opts?: { token?: string | null }) => Promise<Reply>;

async function withApi(fn: (ctx: { store: Store; call: Call; cache: string }) => Promise<void>) {
  const lease = await freshPgStore();
  const store = lease.store;
  const cache = mkdtempSync(join(dir, "cache-"));
  await setConfig(store, "whatsapp_contacts_db_path", "/nonexistent/does/not/exist/whatsapp.db");
  await setConfig(store, "whatsapp_bridge_url", bridgeUrl);
  await setConfig(store, "whatsapp_bridge_token_path", tokenPath);
  await setConfig(store, "whatsapp_media_cache_dir", join(cache, "media"));
  await setConfig(store, "whatsapp_avatar_cache_dir", join(cache, "avatars"));
  const api = createObApi({ store: async () => store, token: () => ({ token: TOKEN, path: "/nowhere/.ob_api_token", reason: null, message: null }) });
  const call: Call = async (path, opts = {}) => {
    const token = opts.token === undefined ? TOKEN : opts.token;
    const res = await api(
      new Request(`http://api-host.local${OB_API_PREFIX}${path}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } }),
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

/** Nothing in a reply, body or header, carries the bridge token or the bridge's address. */
function expectNoBridgeSecrets(r: Reply) {
  const all = [r.text, ...[...r.headers.entries()].map(([k, v]) => `${k}: ${v}`)].join("\n");
  expect(all).not.toContain(BRIDGE_TOKEN);
  expect(all).not.toContain(bridgeUrl);
}

/** The bridge saves the media to a file and answers with its path, as the real one does. */
function downloadOk(bytes: string, filename = "photo.jpg") {
  const p = join(dir, `dl-${crypto.randomUUID()}`);
  writeFileSync(p, bytes);
  return () => Response.json({ success: true, path: p, filename });
}

describe("contract, docs and the route sweep", () => {
  test("each route is a whatsapp-family GET entry and documented", () => {
    for (const p of ROUTES) {
      const entry = OB_API_ROUTES.find((r) => r.path === p && r.method === "GET");
      expect(entry?.family, p).toBe("whatsapp");
      expect(README).toContain(`${OB_API_PREFIX}${p}`);
    }
  });

  test("the sweep plans each route, and a probe with no params gets a JSON 400", async () => {
    const probes = planSweep().probes.map((p) => p.path);
    await withApi(async ({ call }) => {
      for (const p of ROUTES) {
        expect(probes).toContain(p);
        const r = await call(p);
        expect(r.status, p).toBe(400);
        expect(r.body?.error?.code, p).toBe("invalid_request");
      }
    });
  });
});

describe("refusals", () => {
  test("401 without a token", async () => {
    await withApi(async ({ call }) => {
      for (const p of ROUTES) expect((await call(`${p}?chat_jid=x&id=y&jid=z`, { token: null })).status, p).toBe(401);
    });
  });

  test("refused on a team server", async () => {
    await withApi(async ({ store, call }) => {
      await setConfig(store, "team_server", "true");
      for (const p of ROUTES) {
        const r = await call(`${p}?chat_jid=x&id=y&jid=z`);
        expect(r.status, p).toBe(404);
        expect(r.body.error.code, p).toBe("unknown_endpoint");
      }
    });
  });

  test("400 on each missing param", async () => {
    await withApi(async ({ call }) => {
      expect((await call("/whatsapp/thread?limit=3")).status).toBe(400);
      expect((await call(`/whatsapp/media?chat_jid=${ALICE}`)).status).toBe(400);
      expect((await call("/whatsapp/media?id=m1")).status).toBe(400);
    });
  });
});

describe("GET /whatsapp/thread", () => {
  test("default 5, a limit above 15 is 15, and before pages upward", async () => {
    await withApi(async ({ store, call }) => {
      for (let i = 0; i < 20; i++) await post(store, { id: `t${i}`, chat: ALICE, sender: ALICE, ts: minutesAgo(100 - i), content: `msg ${i}` });
      await post(store, { id: "other", chat: BOB, sender: BOB, ts: minutesAgo(1), content: "bob" });
      const q = encodeURIComponent(ALICE);
      const first = await call(`/whatsapp/thread?chat_jid=${q}`);
      expect(first.status).toBe(200);
      expect(first.body.items.map((i: any) => i.id)).toEqual(["t15", "t16", "t17", "t18", "t19"]);
      expect(first.body.hasMore).toBe(true);
      const capped = await call(`/whatsapp/thread?chat_jid=${q}&limit=50`);
      expect(capped.body.items).toHaveLength(15);
      const before = encodeURIComponent(first.body.items[0].ts);
      const older = await call(`/whatsapp/thread?chat_jid=${q}&limit=15&before=${before}`);
      expect(older.body.items.map((i: any) => i.id)).toEqual(Array.from({ length: 15 }, (_, i) => `t${i}`));
      expect(older.body.hasMore).toBe(false);
    });
  });

  test("a bad limit or a non-ISO before is a 400", async () => {
    await withApi(async ({ call }) => {
      const q = encodeURIComponent(ALICE);
      for (const l of ["0", "-3", "abc"]) expect((await call(`/whatsapp/thread?chat_jid=${q}&limit=${l}`)).status, l).toBe(400);
      expect((await call(`/whatsapp/thread?chat_jid=${q}&before=yesterday`)).status).toBe(400);
    });
  });
});

describe("GET /whatsapp/media", () => {
  test("chat media: the bytes, Content-Type, a cacheable Cache-Control and an inline filename", async () => {
    await withApi(async ({ store, call }) => {
      await post(store, { id: "m1", chat: ALICE, sender: ALICE, ts: minutesAgo(5), media: "image" });
      bridge.download = downloadOk("JPEG-MEDIA-BYTES", "photo.jpg");
      const r = await call(`/whatsapp/media?chat_jid=${encodeURIComponent(ALICE)}&id=m1`);
      expect(r.status).toBe(200);
      expect(r.text).toBe("JPEG-MEDIA-BYTES");
      expect(r.headers.get("content-type")).toBe("image/jpeg");
      expect(r.headers.get("cache-control")).toBe("private, max-age=86400");
      expect(r.headers.get("content-disposition")).toBe('inline; filename="photo.jpg"');
      expectNoBridgeSecrets(r);
      // A bridge filename a header cannot carry as is still serves the bytes.
      await post(store, { id: "m3", chat: ALICE, sender: ALICE, ts: minutesAgo(4), media: "image" });
      bridge.download = downloadOk("CYRILLIC", 'фото "1".jpg');
      const odd = await call(`/whatsapp/media?chat_jid=${encodeURIComponent(ALICE)}&id=m3`);
      expect(odd.status).toBe(200);
      expect(odd.headers.get("content-disposition")).toBe('inline; filename="____ _1_.jpg"');
    });
  });

  test("Status media from a sender who is not a favourite is served no-store", async () => {
    await withApi(async ({ store, call }) => {
      await post(store, { id: "s1", chat: STATUS_JID, sender: BOB, ts: minutesAgo(5), media: "image" });
      bridge.download = downloadOk("STATUS-BYTES");
      const r = await call(`/whatsapp/media?chat_jid=${encodeURIComponent(STATUS_JID)}&id=s1`);
      expect(r.status).toBe(200);
      expect(r.text).toBe("STATUS-BYTES");
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      await setChatFavorite(store, BOB, true);
      await post(store, { id: "s2", chat: STATUS_JID, sender: BOB, ts: minutesAgo(4), media: "image" });
      bridge.download = downloadOk("FAV-BYTES");
      const fav = await call(`/whatsapp/media?chat_jid=${encodeURIComponent(STATUS_JID)}&id=s2`);
      expect(fav.headers.get("cache-control")).toBe("private, max-age=86400");
    });
  });

  test("no such message, no media, a failing bridge and a non-AppError fault are each a JSON 404", async () => {
    await withApi(async ({ store, call }) => {
      const q = encodeURIComponent(ALICE);
      await post(store, { id: "text", chat: ALICE, sender: ALICE, ts: minutesAgo(5), content: "hi" });
      await post(store, { id: "m2", chat: ALICE, sender: ALICE, ts: minutesAgo(4), media: "image" });
      const cases: [string, () => Response][] = [
        ["nope", bridge.download],
        ["text", bridge.download],
        ["m2", () => Response.json({ success: false, message: "gone" }, { status: 500 })],
        // the bridge names a file that is not there: readFileSync throws a plain Error
        ["m2", () => Response.json({ success: true, path: join(dir, "missing-file"), filename: "x.jpg" })],
      ];
      const messages: string[] = [];
      for (const [id, answer] of cases) {
        bridge.download = answer;
        const r = await call(`/whatsapp/media?chat_jid=${q}&id=${id}`);
        expect(r.status, id).toBe(404);
        expect(r.headers.get("content-type")).toStartWith("application/json");
        expect(r.body.error.code).toBe("not_found");
        expectNoBridgeSecrets(r);
        messages.push(r.body.error.message);
      }
      expect(messages[3]).toBe("media download failed");
      expect(messages[3]).not.toContain("missing-file");
    });
  });
});

describe("GET /whatsapp/avatar", () => {
  test("the picture's bytes, Content-Type and Cache-Control", async () => {
    await withApi(async ({ call }) => {
      bridge.avatar = () => new Response("AVATAR-BYTES", { headers: { "content-type": "image/jpeg" } });
      const r = await call(`/whatsapp/avatar?jid=${encodeURIComponent(ALICE)}`);
      expect(r.status).toBe(200);
      expect(r.text).toBe("AVATAR-BYTES");
      expect(r.headers.get("content-type")).toBe("image/jpeg");
      expect(r.headers.get("cache-control")).toBe("private, max-age=86400");
      expectNoBridgeSecrets(r);
    });
  });

  test("no picture, a failing bridge and a non-AppError fault are each a JSON 404", async () => {
    await withApi(async ({ store, call }) => {
      const answers = [() => new Response("none", { status: 404 }), () => new Response("boom", { status: 502 })];
      for (const answer of answers) {
        bridge.avatar = answer;
        const r = await call(`/whatsapp/avatar?jid=${encodeURIComponent(BOB)}`);
        expect(r.status).toBe(404);
        expect(r.body.error.code).toBe("not_found");
        expectNoBridgeSecrets(r);
      }
      // A bridge that is not listening: fetch throws a plain error naming the address, which must not cross.
      await setConfig(store, "whatsapp_bridge_url", "http://127.0.0.1:1");
      const down = await call(`/whatsapp/avatar?jid=${encodeURIComponent(BOB)}`);
      expect(down.status).toBe(404);
      expect(down.body.error).toEqual({ code: "not_found", message: "avatar fetch failed" });
      expect(down.text).not.toContain("127.0.0.1:1");
    });
  });
});
