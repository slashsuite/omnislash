













import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { OB_API_AUTH_HEADER } from "./contract.ts";

/** Point the server at a different token file (tests, and a non-default deployment). */
export const OB_API_TOKEN_FILE_ENV = "OB_API_TOKEN_FILE";

/** The default location, outside the repo and outside the database. */
function defaultTokenPath(): string {
  return join(homedir(), ".ob_api_token");
}

export function tokenPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[OB_API_TOKEN_FILE_ENV]?.trim();
  return explicit ? explicit : defaultTokenPath();
}

/**
 * Why the API is not serving, when it is not serving. `absent` is the ordinary "not configured on this
 * host" case; `permissions` and `empty` are misconfigurations that must be shouted about rather than
 * treated as absent, because both look like a working deployment from the outside.
 */
type TokenLoadFailure = "absent" | "permissions" | "empty" | "unreadable";

export interface TokenLoad {
  /** The token, or null when the API must refuse to serve. */
  token: string | null;
  path: string;
  reason: TokenLoadFailure | null;
  /** A sentence for the operator. It names the PATH and never the token. */
  message: string | null;
}

/** Mode bits any principal other than the owner can read or write through. */
const GROUP_OR_OTHER = 0o077;

/**
 * Read the bearer token from its file. Never throws: a server that cannot read its token must start and
 * refuse requests with a named reason, not fail to start and leave the dashboard down with it.
 */
export function loadApiToken(path: string = tokenPath()): TokenLoad {
  let mode: number;
  try {
    mode = statSync(path).mode;
  } catch {
    return {
      token: null,
      path,
      reason: "absent",
      message: `no API token file at ${path}, so the ob API is disabled (set ${OB_API_TOKEN_FILE_ENV} or create it, chmod 600)`,
    };
  }
  if ((mode & GROUP_OR_OTHER) !== 0) {
    return {
      token: null,
      path,
      reason: "permissions",
      message: `${path} is readable beyond its owner (mode ${(mode & 0o777).toString(8)}); refusing to serve the ob API until it is 'chmod 600'`,
    };
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    return {
      token: null,
      path,
      reason: "unreadable",
      message: `could not read ${path}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const token = raw.trim();
  if (!token) {
    return { token: null, path, reason: "empty", message: `${path} is empty; the ob API is disabled until it holds a token` };
  }
  return { token, path, reason: null, message: null };
}

/**
 * The bearer token off a request, or null. Only the `Authorization: Bearer <t>` header is read -- never a
 * query parameter, because a URL is the one place a secret is certain to be logged, by the proxy in front
 * as much as by us.
 */
export function bearerFrom(req: Request): string | null {
  const header = req.headers.get(OB_API_AUTH_HEADER);
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const value = match[1]!.trim();
  return value.length > 0 ? value : null;
}

/**
 * Constant-time comparison. `timingSafeEqual` throws on a length mismatch, which would leak the token's
 * LENGTH through the difference between a throw and a false, so both operands are hashed to a fixed width
 * first -- the standard shape, and the reason this is a function rather than an `===`.
 */
export function tokenMatches(presented: string | null, expected: string | null): boolean {
  if (presented === null || expected === null) return false;
  const a = new Bun.CryptoHasher("sha256").update(presented).digest();
  const b = new Bun.CryptoHasher("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
