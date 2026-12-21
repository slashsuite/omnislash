import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiRouter } from "../../../apps/cli/src/api/serve.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { signWebhookBody, WEBHOOK_SECRET_NAME } from "../../../apps/cli/src/ci-main.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { inMemoryMasterKey, setSecret } from "../../../apps/cli/src/secrets.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { createGoogleStateStore, STATE_TTL_MS } from "../../cli-sources/src/google-hosted.ts";

test("independent HTTPS ingress admits signed pings and hosted consent without a fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ingress-"));
  const db = freshDb();
  try {
    const generated = Bun.spawnSync(["openssl",
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", "key.pem", "-out", "cert.pem",
    ], { cwd: dir });
    expect(generated.exitCode).toBe(0);
    const cert = readFileSync(join(dir, "cert.pem"));
    for (const page of ["about", "privacy", "terms"]) {
      writeFileSync(join(dir, page + ".html"), `<title>${page}</title>`);
    }
    const store = sqliteStoreFor(db);
    const masterKey = inMemoryMasterKey();
    const secret = "fixture-hook";
    const token = "fixture-admin-token";
    await setSecret(store, WEBHOOK_SECRET_NAME, secret, masterKey.get());
    await setSecret(store, "google", JSON.stringify({
      client_id: "fixture", client_secret: "fake", access_token: "old", refresh_token: "old",
      expiry: "2020-01-01T00:00:00Z",
    }), masterKey.get());
    const exchanges: string[] = [];
    const api = createObApi({
      store: async () => store,
      token: () => ({ token, path: "/unused", reason: null, message: null }),
      secrets: { masterKey },
      googleHosted: {
        states: createGoogleStateStore(STATE_TTL_MS),
        exchange: async ({ code, redirectUri }) => {
          exchanges.push(code, redirectUri);
          return { access_token: "new", refresh_token: "new", expires_in: 3600 };
        },
      },
    });
    const router = createApiRouter(dir, api);
    const origin = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      tls: { cert, key: readFileSync(join(dir, "key.pem")) },
      fetch: router,
    });
    try {
      const host = "api.example.test";
      // Synthetic edge policy. Keep these literals independent of the probes below.
      const routes = new Set([
        "POST /api/ob/github/webhook",
        "GET /api/ob/google/auth",
        "GET /api/ob/google/callback",
        "GET /about", "HEAD /about", "GET /privacy", "HEAD /privacy", "GET /terms", "HEAD /terms",
      ]);
      const send = (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set("x-forwarded-host", host);
        headers.set("x-forwarded-proto", "https");
        return fetch(`https://127.0.0.1:${origin.port}${path}`, { ...init, headers, redirect: "manual", tls: { ca: cert } });
      };
      async function edge(path: string, init: RequestInit = {}, site = host) {
        const method = init.method ?? "GET";
        if (site !== host || !routes.has(`${method} ${path.split("?")[0]}`)) {
          return new Response("denied", { status: 404 });
        }
        const response = await send(path, init);
        expect(response.headers.get("x-served-by")).toBe("omnislash-api");
        return response;
      }

      const body = JSON.stringify({ zen: "offline" });
      const ping = (key: string) => edge("/api/ob/github/webhook", {
        method: "POST", body,
        headers: {
          "x-github-event": "ping", "x-github-delivery": "fixture-ping",
          "x-hub-signature-256": signWebhookBody(key, body),
        },
      });
      expect((await ping("wrong")).status).toBe(401);
      const valid = await ping(secret);
      expect(valid.status).toBe(200);
      expect(await valid.json()).toEqual({ delivery: "fixture-ping", ping: true });

      const replay = await ping(secret);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual({ delivery: "fixture-ping", duplicate: true });

      for (const page of ["about", "privacy", "terms"]) {
        expect(await (await edge("/" + page)).text()).toBe(`<title>${page}</title>`);
      }
      // The authenticated client mints state over the private API.
      const mint = await send("/api/ob/google/auth-url", { method: "POST", headers: { authorization: `Bearer ${token}` } });
      expect(mint.status).toBe(200);
      const consent = new URL((await mint.json() as { url: string }).url);
      expect(consent.origin + consent.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      const state = consent.searchParams.get("state");
      expect(state).toBeTruthy();
      const redirect = await edge(`/api/ob/google/auth?state=${state}`);
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe(consent.href);
      const callback = "/api/ob/google/callback";
      expect(consent.searchParams.get("redirect_uri")).toBe(`https://${host}${callback}`);
      expect((await edge(`${callback}?state=${state}&code=fixture`)).status).toBe(200);
      expect(exchanges).toEqual(["fixture", `https://${host}${callback}`]);

      // A missing terminal rule would send unmatched traffic to the old site.
      for (const denied of [await edge("/unknown"), await edge("/about", {}, "other.example.test")]) {
        expect(denied.status).toBe(404);
        expect(await denied.text()).toBe("denied");
      }
      // Even if the edge forwards a bad request, the standalone origin must refuse it.
      const unknown = await send("/unknown");
      expect(unknown.headers.get("x-served-by")).toBe("omnislash-api");
      expect(unknown.status).toBe(404);
      expect((await send("/api/ob/github/webhook")).status).toBe(401);
      expect((await send(callback + "/extra")).status).toBe(401);
      expect((await send("/api/ob/google/auth-url", { method: "POST" })).status).toBe(401);
    } finally {
      await origin.stop(true);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
