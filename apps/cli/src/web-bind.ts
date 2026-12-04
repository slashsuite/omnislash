import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { settingFor } from "./settings.ts";

// ob 192: where `ob web` listens. The dashboard moves to the Proxmox box (ob 181) so it is always on
// and reachable from the phone, which needs a bind address; on a laptop nothing should change and
// nothing should be exposed by accident, so the default is LOOPBACK and every wider bind is explicit.
// Bun.serve with no `hostname` listens on ALL interfaces, so passing this value everywhere is what
// makes the default narrow rather than merely documented.

export const WEB_BIND_DEFAULT = "127.0.0.1";
export const WEB_BIND_ENV = "OMNISLASH_WEB_BIND";
export const WEB_PORT = 5050;

export interface WebBindSources {
  flag?: string | null | undefined;
  env?: string | null | undefined;
  configured?: string | null | undefined;
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** `--bind` > OMNISLASH_WEB_BIND > the `web_bind` config row > loopback. Blank values never win. */
export function resolveWebBind(sources: WebBindSources = {}): string {
  return clean(sources.flag) ?? clean(sources.env) ?? clean(sources.configured) ?? WEB_BIND_DEFAULT;
}

/** A resolved bind, and the one line to print on stderr when a team server replaced what was asked for. */
export interface WebBind {
  bind: string;
  notice: string | null;
}

/** Team mode is on only for the exact value "true"; "1", "TRUE" or "yes" leave it off. */
export async function isTeamServer(store: Store): Promise<boolean> {
  return (await settingFor(store, "team_server")) === "true";
}

/**
 * The effective bind for a live invocation: the flag, the env var, then the DB's `web_bind` row. On a team
 * server (the `team_server` setting is "true") the dashboard stays on loopback, as teamServerBind says.
 */
export async function webBindFor(store: Store, flag?: string | null): Promise<WebBind> {
  const sources: WebBindSources = {
    flag,
    env: process.env[WEB_BIND_ENV] ?? null,
    configured: await settingFor(store, "web_bind"),
  };
  if (await isTeamServer(store)) return teamServerBind(sources);
  return { bind: resolveWebBind(sources), notice: null };
}

/**
 * The bind on a team server, where the dashboard has no auth of its own and so serves this machine only. The
 * winning source is found with resolveWebBind's precedence. A non-loopback `--bind` is a usage error, because
 * the person typing it asked for something the server will not do. A non-loopback env var or `web_bind` row is
 * replaced by loopback with a notice, because it was set before the server became a team server. A loopback
 * winner passes through unchanged.
 */
export function teamServerBind(sources: WebBindSources): WebBind {
  const flag = clean(sources.flag);
  const env = clean(sources.env);
  const configured = clean(sources.configured);
  if (flag !== null) {
    if (isLoopbackBind(flag)) return { bind: flag, notice: null };
    throw new UsageError(`ob web --bind ${flag}: a team server serves the dashboard on ${WEB_BIND_DEFAULT} only`);
  }
  const [value, named] = env !== null ? [env, `${WEB_BIND_ENV}=${env}`] : configured !== null ? [configured, `the web_bind setting ${configured}`] : [null, null];
  if (value === null) return { bind: WEB_BIND_DEFAULT, notice: null };
  if (isLoopbackBind(value)) return { bind: value, notice: null };
  return { bind: WEB_BIND_DEFAULT, notice: `team server: ${named} ignored, the dashboard binds ${WEB_BIND_DEFAULT}` };
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** True when the bind reaches nothing but this machine. Everything else is reachable from the LAN. */
export function isLoopbackBind(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase());
}

/** A host to put in a printed URL: a wildcard bind is not a dialable address, so name loopback. */
export function displayHost(host: string): string {
  const h = host.trim();
  return h === "0.0.0.0" || h === "::" || h === "[::]" ? "localhost" : h;
}

/** The env the dashboard's own Bun server (apps/dashboard/serve.ts) reads for its listen address. */
export function webServeEnv(bind: string, port: number = WEB_PORT): { HOST: string; PORT: string } {
  return { HOST: bind, PORT: String(port) };
}
