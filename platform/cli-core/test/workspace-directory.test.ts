import { expect, spyOn, test } from "bun:test";
import { workspaceDirectory } from "../../../apps/cli/src/workspace-directory.ts";

const pair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const pem = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const key = {
  client_email: "reader@example.com",
  private_key: `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,
};
const domain = "example.com";
const email = "a@example.com";
const tokenUrl = "https://fake.test/token";

test("verifies delegated assertions, refreshes tokens and reads current employment on every lookup", async () => {
  let time = 1700000000000;
  const subject = "admin@example.com";
  const assertions: string[] = [];
  const lookups: string[] = [];
  let reply = Response.json({ primaryEmail: "A@example.com" });
  const fetch = (async (url, init) => {
    if (url === tokenUrl) {
      const form = new URLSearchParams(String(init?.body));
      expect(init?.method).toBe("POST");
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      const jwt = form.get("assertion")!;
      const [header, claims, signature] = jwt.split(".") as [string, string, string];
      expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
      const iat = Math.floor(time / 1000);
      expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
        iss: key.client_email,
        sub: subject,
        aud: tokenUrl,
        scope: "https://www.googleapis.com/auth/admin.directory.user.readonly",
        iat,
        exp: iat + 3600,
      });
      expect(
        await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          pair.publicKey,
          Buffer.from(signature, "base64url"),
          Buffer.from(header + "." + claims),
        ),
      ).toBe(true);
      assertions.push(jwt);
      return Response.json({ access_token: "secret-token", expires_in: 3600 });
    }
    lookups.push(String(url));
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret-token");
    return reply;
  }) as typeof globalThis.fetch;
  const opts = { key, subject, domain, tokenUrl, fetch, now: () => time };
  const d = workspaceDirectory(opts);
  expect(await d.employment("a@sub.example.com")).toBe("unknown");
  expect(await workspaceDirectory({ ...opts, domain: "" }).employment(email)).toBe("unknown");
  expect([assertions.length, lookups.length]).toEqual([0, 0]);
  expect(await d.employment(" A@example.com ")).toBe("active");
  expect(lookups).toEqual([
    "https://admin.googleapis.com/admin/directory/v1/users/a%40example.com?fields=primaryEmail,suspended,archived",
  ]);
  reply = Response.json({ suspended: true });
  expect(await workspaceDirectory(opts).employment(email)).toBe("suspended");
  expect(assertions).toHaveLength(1);
  time += 3601000;
  reply = Response.json({ archived: true });
  expect(await d.employment(email)).toBe("suspended");
  expect(assertions).toHaveLength(2);
  reply = Response.json({ primaryEmail: "other@example.com" });
  expect(await d.employment(email)).toBe("unknown");
  reply = new Response(null, { status: 404 });
  expect(await d.employment(email)).toBe("unknown");
  expect(lookups).toHaveLength(5);
});

test("fails closed, aborts stalled requests and keeps credentials out of warnings", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let jwt = "";
    let aborted = false;
    for (const failure of ["token", "lookup", "network", "timeout"]) {
      const fetch = (async (url, init) => {
        if (url === tokenUrl) {
          jwt = new URLSearchParams(String(init?.body)).get("assertion")!;
          if (failure === "token") return new Response(null, { status: 400 });
          return Response.json({ access_token: "secret-token", expires_in: 3600 });
        }
        if (failure === "network") throw new Error(key.private_key + jwt + "secret-token");
        if (failure === "timeout")
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new Error());
            });
          });
        return new Response(null, { status: 500 });
      }) as typeof globalThis.fetch;
      const d = workspaceDirectory({
        key,
        domain,
        subject: failure + "@example.com",
        fetch,
        tokenUrl,
        timeoutMs: 50,
      });
      expect(await d.employment(email)).toBe("unknown");
      expect(jwt).toBeTruthy();
      expect(JSON.stringify(warn.mock.calls)).not.toContain(jwt);
    }
    expect(aborted).toBe(true);
    expect(warn).toHaveBeenCalledTimes(4);
    const lines = JSON.stringify(warn.mock.calls);
    expect(lines).toContain("token failed (HTTP 400)");
    expect(lines).toContain("lookup failed (HTTP 500)");
    expect(lines).not.toContain(pem);
    expect(lines).not.toContain("secret-token");
  } finally {
    warn.mockRestore();
  }
});
