















/** The sidecar's WebSocket path on the page's own origin. Must match REALTIME_WS_PATH in apps/cli. */
export const REALTIME_WS_PATH = "/api/realtime";

export interface OriginLike {
  protocol: string;
  /** host = hostname plus `:port` when the page has a non-default one. Never a port of our choosing. */
  host: string;
}

/** The WS URL for the realtime sidecar; wss when the page itself is https, on the page's own host. */
export function realtimeWsUrl(loc: OriginLike): string {
  return `${loc.protocol === "https:" ? "wss:" : "ws:"}//${loc.host}${REALTIME_WS_PATH}`;
}

/**
 * The base the sidecar's HTTP proxy endpoints hang off. Empty, deliberately: callers build
 * `${sidecarBaseUrl()}/api/whatsapp/media?...`, which is a root-relative same-origin URL with no
 * scheme, no host and no port for a deployment to get wrong.
 */
export function sidecarBaseUrl(): string {
  return "";
}
