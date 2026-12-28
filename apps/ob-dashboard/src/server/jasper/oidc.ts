import { isSameOrigin } from "../../../../../platform/dashboard-kit/src/server/same-origin.ts";
import { createSigninSession, deleteSigninSession, SESSION_SECONDS } from "../../../../cli/src/jasper-signin.ts";
import { providedStore } from "../../../provided-store.ts";
import { base64url, encoder, fromBase64url, isRecord, open, randomText, readCookie, seal } from "./sealed.ts";

type Config = { domain: string; issuer: string; clientId: string; clientSecret: string; secret: string };
export interface JasperAuth {
  domain: () => Promise<string>;
  load: (domain: string) => Promise<Config>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const FLOW = "jasper_oidc_flow";
const LABEL = "jasper oidc flow v1";
const AUTH = "/projects/auth";
// Keep the registered Google redirect URI and the flow cookie scoped to its path.
const CALLBACK = "/jasper/auth/callback";
const signIn = "/projects/sign-in";
const loopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

function secureUrl(value: unknown, allowHttp: boolean): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || (allowHttp && url.protocol === "http:" && loopback(url));
}

export function returnPath(path: string | null) {
  if (!path || !/^\/projects(?:[/?#]|$)/.test(path) || /\\|\/\//.test(path) || /\p{Cc}/u.test(path)) return "/projects";
  const url = new URL(path, "https://example.com");
  return /^\/projects(?:\/|$)/.test(url.pathname) ? url.pathname + url.search + url.hash : "/projects";
}

function cookie(url: URL, name: string, value = "") {
  const flow = name === FLOW;
  const age = value ? (flow ? 600 : SESSION_SECONDS) : 0;
  return `${name}=${value}; Path=${flow ? "/jasper/auth" : "/"}; HttpOnly; SameSite=Lax; Max-Age=${age}${loopback(url) ? "" : "; Secure"}`;
}

function redirect(location: string, cookies: string[], status = 302) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const value of cookies) headers.append("set-cookie", value);
  return new Response(null, { status, headers });
}

// Only these fixed messages are safe to log. Fetch and database errors can include secrets.
class SignInError extends Error {}

async function issuerJson(auth: JasperAuth, url: string, init: RequestInit = {}) {
  const res = await auth.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new SignInError(`Issuer returned ${res.status}`);
  const data: unknown = await res.json();
  if (!isRecord(data)) throw new SignInError("Invalid response");
  return data;
}

const callback = (url: URL) => url.origin + CALLBACK;

async function start(url: URL, config: Config, auth: JasperAuth) {
  const { issuer, clientId, domain, secret } = config;
  if (!secureUrl(issuer, true)) throw new SignInError("Invalid issuer");
  const doc = await issuerJson(auth, issuer.replace(/\/$/, "") + "/.well-known/openid-configuration");
  const local = loopback(new URL(issuer));
  if (doc.issuer !== issuer || !secureUrl(doc.authorization_endpoint, local) || !secureUrl(doc.token_endpoint, local))
    throw new SignInError("Invalid discovery");
  const methods = doc.token_endpoint_auth_methods_supported;
  const post = Array.isArray(methods) && methods.includes("client_secret_post") && !methods.includes("client_secret_basic");
  const state = randomText(), nonce = randomText(), verifier = randomText();
  const flow = await seal(secret, LABEL, {
    issuer, clientId, state, nonce, verifier, post, endpoint: doc.token_endpoint,
    returnTo: returnPath(url.searchParams.get("returnTo")), expires: Date.now() + 600000,
  });
  const target = new URL(doc.authorization_endpoint);
  const params = new URLSearchParams({
    state, nonce, hd: domain, scope: "openid email profile", response_type: "code",
    client_id: clientId, redirect_uri: callback(url), code_challenge_method: "S256",
    code_challenge: base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)))),
  });
  params.forEach((value, key) => target.searchParams.set(key, value));
  return redirect(target.href, [cookie(url, FLOW, flow)]);
}

// OIDC Core 3.1.3.7 (6): only accept tokens directly from the authenticated TLS exchange.
export function identity(token: unknown, config: Config, nonce: string) {
  if (typeof token !== "string" || token.split(".").length !== 3) return null;
  const claims: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(token.split(".")[1]!)));
  if (!isRecord(claims)) return null;
  const { iss, aud, azp, exp, sub, email, name, hd } = claims;
  const { issuer, clientId, domain } = config;
  if (iss !== issuer && !(issuer === "https://accounts.google.com" && iss === "accounts.google.com")) return null;
  if (Array.isArray(aud) ? !aud.includes(clientId) || azp !== clientId : aud !== clientId) return null;
  if (typeof exp !== "number" || exp <= Date.now() / 1000 || claims.nonce !== nonce) return null;
  if (typeof sub !== "string" || !sub || claims.email_verified !== true || hd !== domain ||
      typeof email !== "string" || !email.toLowerCase().endsWith("@" + domain.toLowerCase())) return null;
  return { google_sub: sub, email, hd, name: typeof name === "string" ? name : email };
}

async function finish(req: Request, url: URL, config: Config, auth: JasperAuth) {
  const flow = await open(config.secret, LABEL, readCookie(req, FLOW));
  const code = url.searchParams.get("code");
  if (!isRecord(flow) || typeof flow.expires !== "number" || flow.expires <= Date.now() ||
      flow.issuer !== config.issuer || flow.clientId !== config.clientId || !code ||
      flow.state !== url.searchParams.get("state") || typeof flow.nonce !== "string" ||
      typeof flow.verifier !== "string" || typeof flow.returnTo !== "string" ||
      !secureUrl(flow.endpoint, loopback(new URL(config.issuer)))) throw new SignInError("Invalid flow");
  const body = new URLSearchParams({
    code, grant_type: "authorization_code", redirect_uri: callback(url), code_verifier: flow.verifier,
  });
  const headers = new Headers();
  if (flow.post) {
    body.set("client_id", config.clientId);
    body.set("client_secret", config.clientSecret);
  } else {
    headers.set("authorization", "Basic " + btoa(config.clientId + ":" + config.clientSecret));
  }
  const data = await issuerJson(auth, flow.endpoint, { method: "POST", body, headers });
  const person = identity(data.id_token, config, flow.nonce);
  if (!person) throw new SignInError("Invalid identity");
  const token = randomText();
  await createSigninSession(await providedStore(), person, token);
  return redirect(flow.returnTo, [cookie(url, FLOW), cookie(url, "jasper_session", token)]);
}

export async function handleAuth(req: Request, url: URL, auth?: JasperAuth) {
  const missing = new Response(null, { status: 404 });
  if (!auth) return missing;
  try {
    const domain = await auth.domain();
    if (!domain) return missing;
    if (req.method === "POST" && url.pathname === AUTH + "/sign-out") {
      if (!isSameOrigin(req)) return new Response(null, { status: 403 });
      const token = readCookie(req, "jasper_session");
      if (token) await deleteSigninSession(await providedStore(), token);
      return redirect(signIn, [cookie(url, "jasper_session")], 303);
    }
    if (req.method === "GET" && url.pathname === AUTH + "/start") return await start(url, await auth.load(domain), auth);
    if (req.method === "GET" && url.pathname === CALLBACK) return await finish(req, url, await auth.load(domain), auth);
    return missing;
  } catch (error) {
    console.warn("Jasper sign-in failed", error instanceof SignInError ? error.message : "Configuration, network or storage unavailable");
    if (url.pathname === CALLBACK) return redirect(signIn + "?error=failed", [cookie(url, FLOW)]);
    return new Response(null, { status: 503 });
  }
}
