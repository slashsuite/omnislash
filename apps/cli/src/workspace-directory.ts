import type { StaffDirectory } from "./staff.ts";

interface Options {
  key: { client_email: string; private_key: string };
  subject: string;
  domain: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  tokenUrl?: string;
  apiUrl?: string;
}

const tokens = new Map<string, { value: string; refreshAt: number }>();

function encode(value: object) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function assertion(key: Options["key"], subject: string, aud: string, iat: number) {
  const pem = key.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "");
  const signingKey = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pem, "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const claims = encode({
    iss: key.client_email,
    sub: subject,
    aud,
    iat,
    exp: iat + 3600,
    scope: "https://www.googleapis.com/auth/admin.directory.user.readonly",
  });
  const input = encode({ alg: "RS256", typ: "JWT" }) + "." + claims;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, Buffer.from(input));
  return input + "." + Buffer.from(signature).toString("base64url");
}

export function workspaceDirectory({
  key,
  subject,
  domain,
  fetch: request = globalThis.fetch,
  now = Date.now,
  timeoutMs = 5000,
  tokenUrl = "https://oauth2.googleapis.com/token",
  apiUrl = "https://admin.googleapis.com/admin/directory/v1",
}: Options): StaffDirectory {
  const cacheKey = JSON.stringify([key.client_email, subject]);
  return {
    async employment(raw) {
      const email = raw.trim().toLowerCase();
      if (!domain || !email.endsWith("@" + domain.toLowerCase())) return "unknown";
      let step = "token";
      let status: number | undefined;
      try {
        const time = now();
        let token = tokens.get(cacheKey);
        if (!token || time >= token.refreshAt) {
          const body = new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: await assertion(key, subject, tokenUrl, Math.floor(time / 1000)),
          });
          const response = await request(tokenUrl, {
            method: "POST",
            body,
            signal: AbortSignal.timeout(timeoutMs),
          });
          status = response.status;
          if (status !== 200) throw new Error();
          const { access_token, expires_in } = (await response.json()) as Record<string, unknown>;
          if (
            typeof access_token !== "string" ||
            !access_token ||
            typeof expires_in !== "number" ||
            !Number.isFinite(expires_in) ||
            expires_in <= 0
          )
            throw new Error();
          token = { value: access_token, refreshAt: time + (expires_in - 60) * 1000 };
          tokens.set(cacheKey, token);
        }
        step = "lookup";
        status = undefined;
        const response = await request(
          apiUrl + "/users/" + encodeURIComponent(email) + "?fields=primaryEmail,suspended,archived",
          {
            headers: { Authorization: "Bearer " + token.value },
            signal: AbortSignal.timeout(timeoutMs),
          },
        );
        status = response.status;
        if (status === 404) return "unknown";
        if (status !== 200) throw new Error();
        const user = (await response.json()) as Record<string, unknown>;
        if (user.suspended === true || user.archived === true) return "suspended";
        if (
          (user.suspended !== undefined && user.suspended !== false) ||
          (user.archived !== undefined && user.archived !== false) ||
          typeof user.primaryEmail !== "string"
        )
          throw new Error();
        return user.primaryEmail.toLowerCase() === email ? "active" : "unknown";
      } catch {
        console.warn(
          `Workspace directory ${step} failed (${status === undefined ? "no HTTP response" : "HTTP " + status})`,
        );
        return "unknown";
      }
    },
  };
}
