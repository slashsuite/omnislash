import { isSameOrigin } from "../../platform/dashboard-kit/src/server/same-origin.ts";
import { approve, cliSessions, minuteLimit } from "../cli/src/cli-approval.ts";
import { findSigninSession, smokeSubject } from "../cli/src/jasper-signin.ts";
import { jasperDomain, providedStore } from "./provided-store.ts";
import { readCookie } from "./src/server/jasper/sealed.ts";

const mayApprove = minuteLimit(30);
const path = "/projects/cli-sign-in";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

// Only log fixed reasons. Request data and database errors can contain credentials.
const failures = {
  method: [405, "Open the sign-in page and submit the form."],
  origin: [403, "Open this page directly on the Projects dashboard and try again."],
  site: [403, "Submit the form from the same Projects dashboard."],
  missingCookie: [401, "Your browser did not send a session. Sign in again and allow cookies."],
  invalidSession: [401, "Your session is no longer valid. Sign in again."],
  smoke: [403, "Use your staff account to approve a command line sign-in."],
  limit: [429, "Too many attempts. Wait a minute and try again."],
  code: [400, "Invalid, expired or already approved code. Check your terminal or run ob signin again."],
  server: [500, "The dashboard could not complete your request. Check your terminal and try again."],
} as const;

function refuse(reason: keyof typeof failures) {
  console.warn("Command line sign-in refused:", reason);
  const [status, message] = failures[reason];
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export async function cliSignIn(req: Request, allow = mayApprove) {
  try {
    return await handle(req, allow);
  } catch {
    return refuse("server");
  }
}

async function handle(req: Request, allow: () => boolean) {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "POST") return refuse("method");
  if (req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) return refuse("origin");
    if (!isSameOrigin(req)) return refuse("site");
  }
  const s = await providedStore();
  const token = readCookie(req, "jasper_session");
  const person = await findSigninSession(s, token ?? "", await jasperDomain());
  if (!person) return req.method === "GET"
    ? Response.redirect(url.origin + "/projects/auth/start?returnTo=" + path)
    : refuse(token ? "invalidSession" : "missingCookie");
  if (await smokeSubject(s, person.personId)) return refuse("smoke");
  let notice = "", revoke;
  if (req.method === "POST") {
    const form = new URLSearchParams(await req.text());
    revoke = form.get("revoke") ?? undefined;
    if (!revoke) {
      if (!allow()) return refuse("limit");
      if (!await approve(s, person.personId, form.get("code") ?? ""))
        return refuse("code");
      notice = "Approved. Return to your terminal.";
    }
  }
  const sessions = await cliSessions(s, person.personId, revoke);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Command line sign-in</title>
    <style>body{font:1rem/1.6 system-ui;max-width:36rem;margin:8vh auto;padding:1rem;color-scheme:light dark}
    button,input{font:inherit;padding:.4rem;margin:.3rem}form{margin-bottom:1rem}</style>
    <main><a href="/projects">Projects</a><h1>Command line sign-in</h1>
    <p>Approve only a code from your own terminal. Anyone with this session can act as
    <strong>${escape(person.email)}</strong> for 12 hours, including decisions and signatures.</p>
    <p role="status">${notice}</p>
    <form method="post" action="${path}"><label>Code from ob signin <input name="code" required autocomplete="off"></label>
    <button>Approve sign-in</button></form><h2>Active command line sessions</h2>
    ${sessions.map(row => `<form method="post" action="${path}">Started ${escape(row.created)}<br>Expires ${escape(row.expires)}
      <button name="revoke" value="${escape(row.id)}">Revoke</button></form>`).join("") || "No active sessions."}</main></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
