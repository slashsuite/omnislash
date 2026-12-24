import { isSameOrigin } from "../../platform/dashboard-kit/src/server/same-origin.ts";
import { approve, cliSessions, minuteLimit } from "../cli/src/cli-approval.ts";
import { findSigninSession, smokeSubject } from "../cli/src/jasper-signin.ts";
import { jasperDomain, providedStore } from "./provided-store.ts";
import { readCookie } from "./src/server/jasper/sealed.ts";

const mayApprove = minuteLimit(30);
const path = "/projects/cli-sign-in";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

export async function cliSignIn(req: Request, allow = mayApprove) {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "POST") return new Response(null, { status: 405 });
  if (req.method === "POST" && (req.headers.get("origin") !== url.origin ||
      !isSameOrigin(req)))
    return new Response(null, { status: 403 });
  const s = await providedStore();
  const person = await findSigninSession(s, readCookie(req, "jasper_session") ?? "", await jasperDomain());
  if (!person) return req.method === "GET"
    ? Response.redirect(url.origin + "/projects/auth/start?returnTo=" + path)
    : new Response(null, { status: 401 });
  if (await smokeSubject(s, person.personId)) return new Response(null, { status: 403 });
  let notice = "", revoke;
  if (req.method === "POST") {
    const form = new URLSearchParams(await req.text());
    revoke = form.get("revoke") ?? undefined;
    if (!revoke) {
      if (!allow()) return new Response(null, { status: 429 });
      if (!await approve(s, person.personId, form.get("code") ?? ""))
        return new Response("Invalid or expired code", { status: 400 });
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
    <form method="post" action="${path}"><label>Code from ob signin <input name="code" required maxlength="10" autocomplete="off"></label>
    <button>Approve sign-in</button></form><h2>Active command line sessions</h2>
    ${sessions.map(row => `<form method="post" action="${path}">Started ${escape(row.created)}<br>Expires ${escape(row.expires)}
      <button name="revoke" value="${escape(row.id)}">Revoke</button></form>`).join("") || "No active sessions."}</main></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
