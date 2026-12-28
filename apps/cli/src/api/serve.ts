import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getStore } from "../db/store.ts";
import { OB_API_PREFIX } from "./contract.ts";
import { obApiForStore } from "./server.ts";

function stamped(response: Response): Response {
  // Redirect headers can be immutable. Wrap the stream without consuming it.
  const result = new Response(response.body, response);
  result.headers.set("x-served-by", "omnislash-api");
  return result;
}

export function createApiRouter(directory: string, api: ReturnType<typeof obApiForStore>) {
  const pages = new Map<string, string>();
  for (const name of ["about", "privacy", "terms"]) {
    const bytes = readFileSync(join(directory, name + ".html"));
    const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!html.trim()) throw new Error("Empty consent page");
    pages.set("/" + name, html);
  }

  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const page = pages.get(path.replace(/\/+$/, ""));
    if (page !== undefined) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return stamped(new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } }));
      }
      return stamped(new Response(request.method === "HEAD" ? null : page, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }));
    }
    if (path === OB_API_PREFIX || path.startsWith(OB_API_PREFIX + "/")) {
      return stamped(await api(request));
    }
    return stamped(new Response(null, { status: 404 }));
  };
}

function setting(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value?.trim()) throw new Error(name);
  return value;
}

if (import.meta.main) {
  let stage = "OMNISLASH_API_PORT (1–65535)";
  try {
    const port = setting("OMNISLASH_API_PORT", "5050");
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error();
    stage = "OMNISLASH_WEB_TLS_CERT and OMNISLASH_WEB_TLS_KEY";
    const cert = readFileSync(setting("OMNISLASH_WEB_TLS_CERT"));
    const key = readFileSync(setting("OMNISLASH_WEB_TLS_KEY"));
    if (!cert.length || !key.length) throw new Error();
    stage = "OMNISLASH_CONSENT_DIR (about.html, privacy.html, terms.html)";
    const directory = setting("OMNISLASH_CONSENT_DIR");
    const api = obApiForStore(() => getStore({ migrate: false }));
    const fetch = createApiRouter(directory, api);
    stage = "TLS certificate, key and listen address";
    Bun.serve({
      hostname: setting("OMNISLASH_API_BIND", "127.0.0.1"),
      port: Number(port),
      idleTimeout: 255,
      tls: { cert, key },
      fetch,
      error: () => stamped(new Response(null, { status: 500 })),
    });
    console.log("OmniSlash HTTPS API listening");
  } catch {
    console.error("OmniSlash API startup failed. Check " + stage);
    process.exit(1);
  }
}
