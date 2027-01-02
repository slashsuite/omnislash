import type { ServerWebSocket } from "bun";
import { nowIso } from "./db.ts";
import { listLiveSpinoffs, type LiveSpinoff } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import type { AgentStatusRow } from "../../../platform/cli-coord/src/agent.ts";
import { buildStatus, type StatusSnapshot } from "./commands/status.ts";
import type { IssueFetcher } from "./wayfinder.ts";
import { latestStandup, effectiveText, lastStandupAt, type StandupRow } from "./commands/standup.ts";
import { latestPerChat, threadPageForChat, type WhatsappChatItem } from "../../../platform/cli-whatsapp/src/ingest/whatsapp.ts";
import { fetchWhatsappMedia } from "../../../platform/cli-whatsapp/src/whatsapp/media.ts";
import {
  statusHistoryPage,
  statusTray,
  shouldPersistWhatsappMedia,
  type StatusPerson,
} from "../../../platform/cli-whatsapp/src/whatsapp/status.ts";
import { fetchWhatsappAvatar } from "../../../platform/cli-whatsapp/src/whatsapp/avatar.ts";
import { transcribeWhatsappMessage } from "../../../platform/cli-whatsapp/src/whatsapp/transcribe.ts";
import { AppError } from "./errors.ts";
import { itemsStamp } from "./items.ts";
import { decisionsStamp } from "./decisions.ts";
import { schedulesStamp } from "./scheduled-jobs.ts";
import { getStore, type Store } from "./db/store.ts";
import { computeAlerts, filterSnoozed } from "./commands/alerts.ts";
import { getFocusProject } from "./config.ts";
import { settingNumFor } from "./settings.ts";
import { isTeamServer } from "./web-bind.ts";

/** The stored standup doc (086) + its effective text, for the editable surface (088). */
type StandupDoc = StandupRow & { effective_md: string | null };

/**
 * One row of the read-only WhatsApp dashboard feed (156): a CHAT-LIST row (the latest message per chat,
 * WhatsApp-home style), not a per-message row. `name` is resolved read-only from the person registry and
 * the bridge's whatsmeow contacts (see resolveChatName), falling back to chat_name / a shortened jid —
 * never a raw phone number. Structurally identical to WhatsappChatItem (the ingest reader's shape).
 */
type WhatsappFeedItem = WhatsappChatItem;

const WHATSAPP_FEED_LIMIT = 50;

















export interface Snapshot {
  at: string;


  status: Omit<StatusSnapshot, "completed_spinoffs">;
  standupDoc: StandupDoc | null;
  lastStandupAt: string | null;
  spinoffs: LiveSpinoff[];
  agents: AgentStatusRow[];
  whatsapp: WhatsappFeedItem[];
  whatsappStatus: StatusPerson[];
  alertCount: number;
  alertCountsByTeam?: Record<string, number>;
  branchAgeMax: number;
  itemsStamp: string;
  decisionsStamp: string;
  schedulesStamp: string;
}

/** What the sidecar pushes: a team server's snapshot carries no WhatsApp feed and no Status tray. */
export type PushedSnapshot = Omit<Snapshot, "whatsapp" | "whatsappStatus"> & Partial<Pick<Snapshot, "whatsapp" | "whatsappStatus">>;

/**
 * The snapshot the sidecar pushes over its socket. On a team server the WhatsApp feed and the Status tray are the
 * owner's, so they are left out, as GET /snapshot leaves them out.
 */
async function pushedSnapshotFrom(store: Store, fetchIssues?: IssueFetcher): Promise<PushedSnapshot> {
  const snapshot = await snapshotFrom(store, fetchIssues);
  if (!(await isTeamServer(store))) return snapshot;
  const { whatsapp: _feed, whatsappStatus: _tray, ...rest } = snapshot;
  return rest;
}

/**
 * Whether two snapshots say the same thing (OB-1944). The top-level `at` is the read time, nowIso() on
 * every read, so it is left out; every other field, nested `at` values included, is compared, because a
 * nested `at` is real data (a message time) and a change in one is a change.
 */
export function sameSnapshot(a: PushedSnapshot, b: PushedSnapshot): boolean {
  const { at: _a, ...restA } = a;
  const { at: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

/** A snapshot of the surfaces (079's pure readers) from the store. Never advances any cursor.
 *  `fetchIssues` is the wayfinder-frontier seam (221) — injectable so tests never hit GitHub. */
export async function snapshotFrom(store: Store, fetchIssues?: IssueFetcher): Promise<Snapshot> {
  const { completed_spinoffs: _done, ...status } = await buildStatus(store, fetchIssues);
  const doc = await latestStandup(store);
  const whatsapp: WhatsappFeedItem[] = await latestPerChat(store, {
    limit: WHATSAPP_FEED_LIMIT,
  });
  const whatsappStatus = (await statusTray(store)).people;


  const activeAlerts = await filterSnoozed(
    store,
    await computeAlerts(store, { focusProject: await getFocusProject(store) }),
  );
  const alertCount = activeAlerts.length;
  const alertCountsByTeam: Record<string, number> = {};
  for (const a of activeAlerts) {
    if (a.team) alertCountsByTeam[a.team] = (alertCountsByTeam[a.team] ?? 0) + 1;
  }
  return {
    at: nowIso(),
    status,
    standupDoc: doc ? { ...doc, effective_md: effectiveText(doc) } : null,
    lastStandupAt: await lastStandupAt(store),
    spinoffs: await listLiveSpinoffs(store),
    agents: status.agents,
    whatsapp,
    whatsappStatus,
    alertCount,
    alertCountsByTeam,
    branchAgeMax: await settingNumFor(store, "branch_age_days"),
    itemsStamp: await itemsStamp(store),
    decisionsStamp: await decisionsStamp(store),
    schedulesStamp: await schedulesStamp(store),
  };
}





const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}
















/** Hard cap on messages a thread page returns (here and on the ob API) — never load the whole history at once (168). */
export const WHATSAPP_THREAD_CAP = 15;
/** Default thread window when the caller omits `limit` (the UI opens with the last 5). */
export const WHATSAPP_THREAD_DEFAULT = 5;
/** Hard cap on Status history items per page (629). */
export const WHATSAPP_STATUS_CAP = 30;
export const WHATSAPP_STATUS_DEFAULT = 20;

/**
 * Route an /api/whatsapp/* request. Returns a Response for a matched route, or null when the path is not
 * a whatsapp media route (so the caller falls through to the WS upgrade). Testable
 * directly (no socket): pass a `store`; in the server the sidecar passes its own.
 */
export async function handleWhatsappRequest(
  req: Request,
  opts: { store?: Store },
): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/whatsapp/")) return null;


  const store = opts.store ?? (await getStore());
  if (await isTeamServer(store)) {
    return new Response(JSON.stringify({ error: "the WhatsApp routes are closed on a team server" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

  const isTranscribe = url.pathname === "/api/whatsapp/transcribe";
  {
    if (url.pathname === "/api/whatsapp/media" && req.method === "GET") {
      const chatJid = url.searchParams.get("chat_jid");
      const id = url.searchParams.get("id");
      if (!chatJid || !id) return json({ error: "chat_jid and id query params are required" }, 400);
      try {
        const persist = await shouldPersistWhatsappMedia(store, chatJid, id);
        const media = await fetchWhatsappMedia(store, { chatJid, id, persist });
        return new Response(media.bytes as Uint8Array<ArrayBuffer>, {
          status: 200,
          headers: {
            "Content-Type": media.contentType,
            "Cache-Control": persist ? "private, max-age=86400" : "private, no-store",
            "Content-Disposition": `inline; filename="${media.filename}"`,
            ...CORS_HEADERS,
          },
        });
      } catch (e) {
        return json({ error: e instanceof AppError ? e.message : "media download failed" }, 404);
      }
    }

    if (url.pathname === "/api/whatsapp/avatar" && req.method === "GET") {
      const jid = url.searchParams.get("jid");
      if (!jid) return json({ error: "jid query param is required" }, 400);
      try {
        const avatar = await fetchWhatsappAvatar(store, { jid });
        if (!avatar) return json({ error: "no avatar" }, 404);
        return new Response(avatar.bytes as Uint8Array<ArrayBuffer>, {
          status: 200,
          headers: {
            "Content-Type": avatar.contentType,
            "Cache-Control": "private, max-age=86400",
            ...CORS_HEADERS,
          },
        });
      } catch (e) {
        return json({ error: e instanceof AppError ? e.message : "avatar fetch failed" }, 404);
      }
    }

    if (url.pathname === "/api/whatsapp/status" && req.method === "GET") {
      const raw = Number(url.searchParams.get("limit"));
      const limit =
        Number.isFinite(raw) && raw > 0 ? Math.min(raw, WHATSAPP_STATUS_CAP) : WHATSAPP_STATUS_DEFAULT;
      const before = url.searchParams.get("before") || undefined;
      const senderJid = url.searchParams.get("sender") || undefined;
      return json(
        before ? await statusHistoryPage(store, { limit, before, senderJid }) : await statusTray(store),
      );
    }

    if (url.pathname === "/api/whatsapp/thread" && req.method === "GET") {
      const chatJid = url.searchParams.get("chat_jid");
      if (!chatJid) return json({ error: "chat_jid query param is required" }, 400);
      const raw = Number(url.searchParams.get("limit"));

      const limit =
        Number.isFinite(raw) && raw > 0 ? Math.min(raw, WHATSAPP_THREAD_CAP) : WHATSAPP_THREAD_DEFAULT;

      const before = url.searchParams.get("before") || undefined;
      return json(await threadPageForChat(store, chatJid, { limit, ...(before !== undefined && { before }) }));
    }

    if (isTranscribe && req.method === "POST") {
      let body: { chat_jid?: unknown; id?: unknown };
      try {
        body = (await req.json()) as { chat_jid?: unknown; id?: unknown };
      } catch {
        return json({ ok: false, error: "invalid JSON body" }, 400);
      }
      const chatJid = body.chat_jid;
      const id = body.id;
      if (typeof chatJid !== "string" || !chatJid || typeof id !== "string" || !id) {
        return json({ ok: false, error: "chat_jid and id are required" }, 400);
      }
      try {
        const result = await transcribeWhatsappMessage(store, { chatJid, id });
        return result.ok
          ? json({ ok: true, transcript: result.text })
          : json({ ok: false, reason: result.reason });
      } catch (e) {
        return json({ ok: false, error: e instanceof AppError ? e.message : "transcription failed" }, 400);
      }
    }

    return json({ error: "not found" }, 404);
  }
}

/**
 * How often the sidecar re-reads while a client is connected (337).
 *
 * Two seconds, and the number is a judgement rather than a measurement: the surface it feeds is a
 * personal dashboard on a second screen, where "within a couple of seconds" is indistinguishable from
 * instant, and the read is skipped entirely when nobody is looking. The file-watch it replaces pushed
 * within ~250ms of a write; that latency was free because the trigger was the write itself, and it is
 * not worth buying back with a poll five times as often.
 */
const REALTIME_POLL_MS = 2000;

/**
 * Where the realtime WebSocket lives when the sidecar is mounted under the dashboard's OWN origin
 * (358). `/` on that origin is the dashboard page itself, so the socket needs a path of its own.
 *
 * This is a PATH and not a port on purpose. The page used to dial `<its own hostname>:5051`, which is
 * right on the LAN and unreachable through the Cloudflare tunnel (354) -- Cloudflare's proxy carries a
 * fixed set of ports and 5051 is not among them, so every sidecar request through the tunnel returned
 * 503 or hung: no WhatsApp thread, no avatars, no media, and a realtime socket that never connected so
 * the header read "offline". A same-origin path has no port to be wrong about, and `wss` upgrades on
 * the page's own host and port without any extra hostname or Access policy.
 */
export const REALTIME_WS_PATH = "/api/realtime";

/** The sidecar's HTTP route prefixes, for callers that must decide BEFORE reading a body. */
const SIDECAR_PREFIXES = ["/api/whatsapp/", REALTIME_WS_PATH] as const;

/**
 * Whether a path belongs to the sidecar rather than to the dashboard's static layer or its router.
 * `apps/dashboard/serve.ts` asks this first, the same way it asks `isObApiPath` (352): a sidecar path
 * must never fall through to the router's notFound, which would answer with an HTML 404.
 */
export function isSidecarPath(pathname: string): boolean {
  return SIDECAR_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`));
}

/** A sidecar that some other `Bun.serve` hosts: its fetch branch, its websocket handlers, its poll. */
export interface SidecarMount {
  /** Answer a sidecar request, or return null when the path is not the sidecar's. */
  fetch: (req: Request, upgrade: (req: Request) => boolean) => Promise<Response | null | undefined>;
  websocket: {
    open: (ws: ServerWebSocket<unknown>) => void;
    close: (ws: ServerWebSocket<unknown>) => void;
    message: () => void;
  };
  clientCount: () => number;
  poll: () => Promise<boolean>;
  stop: () => void;
}

/**
 * The sidecar's behaviour, with no listener of its own (358). `apps/ob-dashboard/serve.ts` mounts it
 * into the app's own server, so the browser reaches these routes on the page's own origin.
 */
export function createSidecar(
  opts: {
    /**
     * The store every route and every push reads through (337). Optional so a test can start a sidecar
     * without one; absent, the per-process store is resolved on first use, which is the configured
     * engine rather than a file this module picked for itself. A thunk (OB-1617) lets a host hand its
     * own singleton through, opened with the options it chose (the dashboard's `migrate: false`).
     */
    store?: Store | (() => Promise<Store>) | undefined;
    debounceMs?: number | undefined;
    /** How often the snapshot is re-read while a client is connected (337). */
    pollMs?: number | undefined;
  } = {},
): SidecarMount {
  const storeFor = async (): Promise<Store> =>
    typeof opts.store === "function" ? opts.store() : (opts.store ?? (await getStore()));
  const pollMs = opts.pollMs ?? opts.debounceMs ?? REALTIME_POLL_MS;
  const clients = new Set<ServerWebSocket<unknown>>();




  let lastPushed: PushedSnapshot | null = null;




  let tail: Promise<void> | null = null;
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = (tail ?? Promise.resolve()).then(fn);
    const mine: Promise<void> = run
      .then(
        () => {},
        () => {},
      )
      .then(() => {
        if (tail === mine) tail = null;
      });
    tail = mine;
    return run;
  };

  const read = async (): Promise<PushedSnapshot> => pushedSnapshotFrom(await storeFor());

  const send = (ws: ServerWebSocket<unknown>) =>
    enqueue(async () => {
      const data = await read();



      if (lastPushed === null) lastPushed = data;
      ws.send(JSON.stringify({ type: "snapshot", data }));
    });
  /** Re-read and push, but only when something actually moved. Returns whether it pushed. */
  const broadcast = (): Promise<boolean> =>
    enqueue(async () => {
      if (clients.size === 0) return false;
      const data = await read();
      if (lastPushed !== null && sameSnapshot(data, lastPushed)) return false;
      lastPushed = data;
      const msg = JSON.stringify({ type: "snapshot", data });
      for (const ws of clients) ws.send(msg);
      return true;
    });





  const timer = setInterval(() => {
    if (tail === null) void broadcast().catch(() => {});
  }, pollMs);

  timer.unref?.();

  return {
    async fetch(req, upgrade) {
      const path = new URL(req.url).pathname;

      if (path === REALTIME_WS_PATH) {
        if (upgrade(req)) return undefined;
        return new Response("omnislash realtime\n");
      }

      const whatsapp = await handleWhatsappRequest(req, { store: await storeFor() });
      if (whatsapp) return whatsapp;
      return null;
    },
    websocket: {
      open(ws) {
        clients.add(ws);
        void send(ws).catch(() => {});
      },
      close(ws) {
        clients.delete(ws);

        if (clients.size === 0) lastPushed = null;
      },
      message() {},
    },
    clientCount: () => clients.size,
    /** Re-read now rather than at the next tick. The seam a test drives instead of sleeping. */
    poll: () => broadcast(),
    stop() {
      clearInterval(timer);
    },
  };
}
