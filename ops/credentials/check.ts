import { createPrivateKey, X509Certificate } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { loadScopedTokens } from "../../apps/cli/src/api/scoped-tokens.ts";
import { loadApiToken } from "../../apps/cli/src/api/token.ts";
import { fileMasterKey } from "../../apps/cli/src/secrets.ts";

const profiles = ["api", "ob-web", "deploy"] as const;
export type Profile = (typeof profiles)[number];

function directDatabase(bytes: Buffer): boolean {
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  // Python and JS trim different Unicode whitespace. Require ASCII before either can trim it.
  if (/[^\x20-\x7e\t\r\n]/.test(raw)) return false;
  const value = raw.trim();
  if (/[\x00-\x1f\x7f]/.test(decodeURIComponent(value))) return false;
  const parts = /^postgres(?:ql)?:\/\/([^/?]+)(\/[a-z0-9._~!$&'()*+,;=:%/-]+)(\?.*)?$/i.exec(value);
  if (!parts) return false;
  if (parts[3] && !/^\?sslmode=(disable|allow|prefer|require|verify-ca|verify-full)$/.test(parts[3])) return false;
  const authority = parts[1]!;
  if (!/^(?:[a-z0-9._~!$&'()*+,;=:%-]+@)?(?:[a-z0-9_.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?$/i.test(authority)) return false;
  const url = new URL(value);
  // Backup passes the host literally and decodes the original path. URL removes dot segments.
  return url.port !== "0" && decodeURIComponent(parts[2]!) === decodeURIComponent(url.pathname);
}

// Only the current field may cross the error boundary, even for loader or parser errors.
let field = "profile";
function file(name: string): string {
  field = name;
  const path = process.env[name];
  if (!path || path !== path.trim() || !isAbsolute(path)) throw new Error();
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new Error();
  if (name !== "OMNISLASH_WEB_TLS_CERT" && (stat.uid !== process.geteuid!() || (stat.mode & 0o7777) !== 0o600)) {
    throw new Error();
  }
  return path;
}

try {
  const profile = process.argv[2];
  if (process.argv.length !== 3 || !profiles.some(name => name === profile)) throw new Error();
  field = "OMNISLASH_PG_URL";
  if (process.env.OMNISLASH_PG_URL !== undefined) throw new Error();
  if (!directDatabase(readFileSync(file("OMNISLASH_PG_URL_FILE")))) throw new Error();
  fileMasterKey(file("OMNISLASH_MASTER_KEY_FILE")).get();

  if (profile !== "deploy") {
    const leaf = new X509Certificate(readFileSync(file("OMNISLASH_WEB_TLS_CERT")));
    const key = createPrivateKey(readFileSync(file("OMNISLASH_WEB_TLS_KEY")));
    if (!leaf.checkPrivateKey(key)) throw new Error();
  }
  if (profile === "api") {
    if (!loadApiToken(file("OB_API_TOKEN_FILE")).token) throw new Error();
    if (process.env.OB_API_TOKENS_FILE !== undefined && loadScopedTokens(file("OB_API_TOKENS_FILE")).message) {
      throw new Error();
    }
  }
} catch {
  console.error(field);
  process.exitCode = 1;
}
