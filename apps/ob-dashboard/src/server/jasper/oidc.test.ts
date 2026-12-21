import { expect, test } from "bun:test";
import { handleAuth, identity, returnPath } from "./oidc.ts";
import { seal } from "./sealed.ts";

const issuer = "http://127.0.0.1:9001";
const config = { issuer, domain: "example.com", clientId: "app", clientSecret: "password", secret: "key" };
const valid = {
  iss: issuer, sub: "one", aud: "app", nonce: "n", exp: Date.now() / 1000 + 120,
  email_verified: true, hd: config.domain, email: "Sam@EXAMPLE.COM", name: "Sam",
};
function check(patch: Record<string, unknown>) {
  const data = Buffer.from(JSON.stringify({ ...valid, ...patch })).toString("base64url");
  return identity("e30." + data + ".", config, "n");
}

test("accepts verified Workspace claims with matching audience and nonce", () => {
  expect(check({})?.google_sub).toBe("one");
  expect(check({ aud: ["app"], azp: "app" })?.google_sub).toBe("one");
});
for (const patch of [
  { email_verified: false }, { hd: undefined }, { hd: "other.example.com" }, { email: "sam@other.example.com" },
  { aud: "other" }, { aud: ["app"] }, { aud: ["app"], azp: "other" }, { iss: "other" },
  { exp: 1 }, { nonce: "other" }, { sub: "" },
]) {
  test("rejects invalid " + Object.keys(patch).join(",") + " " + JSON.stringify(patch), () => {
    expect(check(patch)).toBeNull();
  });
}

test("redirects stay within Jasper", () => {
  for (const path of ["https://evil.example", "//evil.example", "/tokens", "/projects/../tokens", "/projectsish"])
    expect(returnPath(path)).toBe("/projects");
  expect(returnPath("/projects/tasks?q=1")).toBe("/projects/tasks?q=1");
});

test("discovery refuses insecure token endpoints", async () => {
  const url = new URL("https://example.com/projects/auth/start");
  const res = await handleAuth(new Request(url), url, {
    domain: async () => config.domain, load: async () => config,
    fetch: async () => Response.json({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: "http://example.com/token" }),
  });
  expect(res.status).toBe(503);
});

test("wrong state, tampering and expiry clear the flow before exchange", async () => {
  const url = new URL("https://example.com/jasper/auth/callback?code=c&state=s");
  const flow = { issuer, clientId: "app", state: "s", nonce: "n", verifier: "v", endpoint: issuer + "/token",
    returnTo: "/projects", expires: Date.now() + 60000 };
  let calls = 0;
  for (const patch of [{ state: "other" }, { expires: 1 }, {}]) {
    const value = await seal(config.secret, "jasper oidc flow v1", { ...flow, ...patch });
    const cookie = "jasper_oidc_flow=" + (Object.keys(patch).length ? value : "x" + value);
    const res = await handleAuth(new Request(url, { headers: { cookie } }), url, {
      domain: async () => config.domain, load: async () => config,
      fetch: async () => { calls++; return Response.json({}); },
    });
    expect(res.headers.get("location")).toStartWith("/projects/sign-in?error=");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0; Secure");
  }
  expect(calls).toBe(0);
});
