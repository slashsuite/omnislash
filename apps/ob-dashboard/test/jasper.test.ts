import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createLink } from "../../cli/src/jasper-link.ts";
import { raiseIncident } from "../../cli/src/incident.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { setConfig } from "../../cli/src/config.ts";
import { settingFor } from "../../cli/src/settings.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";

test("built Jasper signs in through discovery, rejects personal accounts and revokes sessions", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  let nonce = "", challenge = "", email = "sam@example.com", missing = false;
  const host = { hostname: "127.0.0.1", port: 0 };
  const fake = Bun.serve({ ...host, async fetch(req) {
    const { origin, pathname, searchParams } = new URL(req.url);
    if (pathname === "/.well-known/openid-configuration") return Response.json({
      issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
    });
    if (pathname === "/authorize") {
      expect(searchParams.get("hd")).toBe("example.com");
      nonce = searchParams.get("nonce")!;
      challenge = searchParams.get("code_challenge")!;
      const callback = new URL(searchParams.get("redirect_uri")!);
      callback.searchParams.set("state", searchParams.get("state")!);
      callback.searchParams.set("code", "grant");
      return Response.redirect(callback, 302);
    }
    expect(pathname).toBe("/token");
    expect(req.headers.get("authorization")).toBe("Basic " + btoa("client:password"));
    const params = new URLSearchParams(await req.text());
    expect(params.get("code")).toBe("grant");
    expect(createHash("sha256").update(params.get("code_verifier")!).digest("base64url")).toBe(challenge);
    const claims = { iss: origin, aud: "client", nonce, exp: Date.now()/1000 + 60, email,
      sub: email === "other@example.com" ? "456" : "123", name: "Sam", email_verified: true, hd: email.split("@")[1] };
    return Response.json({ id_token: "e30." + Buffer.from(JSON.stringify(claims)).toString("base64url") + "." });
  } });
  const issuer = fake.url.origin;
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({ ssr, sidecar, clientDir: join(dist, "client"), swSource: null,
    jasperAuth: {
      domain: () => settingFor(store, "jasper_signin_domain"),
      async load(domain) {
        if (missing) throw new Error("Missing key");
        return { issuer, domain, clientId: "client", clientSecret: "password", secret: "test" };
      },
      fetch(url, init) {
        if (new URL(url).origin !== issuer) throw new Error("Unexpected issuer");
        return fetch(url, init);
      },
    },
  });
  const server = Bun.serve({ ...host, ...handler });
  const base = server.url.origin;
  const get = (path: string, cookie = "") => fetch(base + path, { redirect: "manual", headers: { cookie } });
  const start = "/projects/auth/start";
  const sessions = () => store.q.select().from(store.t.signinSession);
  const domain = (value: string) => setConfig(store, "jasper_signin_domain", value);
  async function login(path = start) {
    const res = await get(path);
    expect(res.status).toBe(302);
    const flow = res.headers.get("set-cookie")!.split(";")[0]!;
    const authorize = new URL(res.headers.get("location")!);
    expect(authorize.origin).toBe(issuer);
    const back = await fetch(authorize, { redirect: "manual" });
    const callback = new URL(back.headers.get("location")!);
    expect(callback.origin).toBe(base);
    expect(callback.pathname).toBe("/jasper/auth/callback");
    return get(callback.pathname + callback.search, flow);
  }
  async function signedIn(path = start, destination = "/projects") {
    const res = await login(path);
    expect(res.headers.get("location")).toBe(destination);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some(c => c.startsWith("jasper_oidc_flow=;") && c.includes("Max-Age=0"))).toBeTrue();
    const session = cookies.find(c => c.startsWith("jasper_session="))!;
    expect(session).toContain("Path=/; HttpOnly; SameSite=Lax; Max-Age=43200");
    return session.split(";")[0]!;
  }
  try {
    for (const [oldPath, target] of [
      ["/jasper", "/projects"],
      ["/jasper/projects", "/projects"],
      ["/jasper/test/projects?stage=2", "/projects/test?stage=2"],
      ["/jasper/l/example", "/projects/l/example"],
    ] as const) {
      const bookmark = await get(oldPath);
      expect(bookmark.status).toBe(302);
      expect(bookmark.headers.get("location")).toBe(target);
    }
    expect((await get(start)).status).toBe(404);
    expect(await (await get("/projects/sign-in")).text()).toContain("Sign-in is not set up");
    await domain("example.com");
    missing = true;
    expect((await get(start)).status).toBe(503);
    missing = false;
    const cookie = await signedIn();
    expect(await store.q.select().from(store.t.signinPerson)).toHaveLength(1);
    const rows = await sessions();
    expect(rows).toHaveLength(1);
    const token = cookie.split("=")[1]!;
    expect(rows[0]!.token_sha256).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(rows)).not.toContain(token);
    missing = true;
    const home = await (await get("/projects/my-work", cookie)).text();
    expect(home).toContain(">Sam<");
    expect(home).toContain(">sam@example.com<");
    expect(home).toContain("No staff roles.");
    const logout = (origin: string) => fetch(base + "/projects/auth/sign-out", {
      method: "POST", redirect: "manual", headers: { origin, cookie },
    });
    expect((await logout("https://evil.example")).status).toBe(403);
    expect(await sessions()).toHaveLength(1);
    expect((await logout(base)).status).toBe(303);
    expect(await sessions()).toHaveLength(0);
    expect((await get("/projects/my-work", cookie)).headers.get("location")).toContain("/projects/sign-in");
    missing = false;
    email = "sam@gmail.com";
    expect((await login()).headers.get("location")).toStartWith("/projects/sign-in?error=");
    expect(await sessions()).toHaveLength(0);
    email = "sam@example.com";
    const { ref, receivedAt } = await raiseIncident(store, {
      raisedBy: "reporter@example.com", source: "staff", details: "Saved incident details",
    }, { routing: { io: email, deputyIo: null }, checkDetails: async () => ({ verdict: "pass" }) });
    await store.q.insert(store.t.staffRole).values({ email, role: "io", set_by: "admin", set_at: receivedAt });
    const path = "/projects/l/" + await createLink(store, "incident", ref);
    const redirect = new URL((await get(path)).headers.get("location")!, base);
    expect(redirect.pathname).toBe("/projects/sign-in");
    expect(redirect.searchParams.get("returnTo")).toBe(path);
    const signIn = await (await get(redirect.pathname + redirect.search)).text();
    const href = signIn.match(/href="(\/projects\/auth\/start\?[^"]+)"/)?.[1];
    expect(href).toBe(start + "?returnTo=" + encodeURIComponent(path));
    const second = await signedIn(href, path);
    const page = await (await get(path, second)).text();
    for (const value of [ref, receivedAt, "Raised by staff", "Saved incident details"]) expect(page).toContain(value);
    expect(await (await get("/projects/my-work", second)).text()).toContain("Role: Information Officer");
    async function unavailable(url: string, session: string) {
      const html = await (await get(url, session)).text();
      expect(html).toContain("This link is not available to you.");
      expect(html).not.toContain(ref);
      expect(html).not.toContain("Saved incident details");
    }
    await unavailable("/projects/l/" + "x".repeat(43), second);
    email = "other@example.com";
    const other = await signedIn();
    await unavailable(path, other);
    await store.q.update(store.t.staffRole).set({ ended_at: new Date().toISOString() });
    await unavailable(path, second);
    expect(await (await get("/projects/my-work", second)).text()).toContain("No staff roles.");
    await domain("");
    expect((await get("/projects/my-work", second)).headers.get("location")).toContain("/projects/sign-in");
    expect(await sessions()).toHaveLength(2);
  } finally {
    sidecar.stop();
    await server.stop(true);
    await fake.stop(true);
    db.close();
  }
});
