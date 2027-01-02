import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, desc, eq, gte, inArray, lt, lte, max, sql } from "drizzle-orm";
import { recordEventFor } from "../../../../apps/cli/src/events.ts";
import { getCursorFor, setCursorFor, normalizeSince, settingFor } from "../../../../apps/cli/src/settings.ts";
import { nowIso } from "../../../../apps/cli/src/db.ts";
import { readBool, type Store } from "../../../../apps/cli/src/db/store.ts";
import { listPersonsFor, resolvePersonFor } from "../../../../apps/cli/src/commands/person.ts";
import { expandHome } from "../../../../apps/cli/src/net.ts";
import { AppError } from "../../../../apps/cli/src/errors.ts";










const CURSOR_KEY = "whatsapp_since";

/** Default hard cap on messages ingested per run (ticket-140 lesson: never ingest unbounded). */
const DEFAULT_MAX_MESSAGES = 2000;

/**
 * How far back each sync re-reads outbound receipts from the bridge (1936). The cursor select only walks
 * FORWARD by message timestamp, so a receipt that lands after the cursor moved past its message is
 * invisible to it; this sweep gives those rows a second, bounded chance. 48 hours is far longer than
 * WhatsApp takes to deliver a read receipt, and short enough that the sweep stays two index reads.
 */
const RECEIPT_SWEEP_HOURS = 48;

/**
 * Receipt ranks (1936). WhatsApp advances a receipt `sent` -> `delivered` -> `read` -> `played`, and the
 * bridge writes exactly those words; anything else ranks 0 and never wins, so it is never stored over a
 * real receipt. The old upsert wrote whatever it saw, so a re-read `delivered` after a `read` moved the
 * status BACKWARDS and lost the tick. Only forward now.
 */
const RECEIPT_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, played: 4 };

/**
 * Does a bridge receipt ADVANCE a stored status (1936)? Only an OUTBOUND message has a receipt at all: an
 * inbound row never takes one, so it keeps NULL. On an outbound row a stored NULL ranks as `sent` (NULL has
 * always meant that there, and the two shapes are the same fact), and a receipt of equal or lower rank, or
 * an unrecognised one, does not write. Pure.
 */
function receiptAdvances(
  stored: string | null | undefined,
  isFromMe: boolean,
  next: string | null | undefined,
): boolean {
  if (!isFromMe) return false;
  const storedRank = RECEIPT_RANK[stored ?? ""] ?? RECEIPT_RANK.sent!;
  return (RECEIPT_RANK[next ?? ""] ?? 0) > storedRank;
}

/** One row from the bridge messages table (joined to chats for the chat name). */
interface BridgeRow {
  id: string;
  chat_jid: string;
  chat_name: string | null;
  sender_jid: string | null;
  content: string | null;
  timestamp: string | number | null;
  is_from_me: number | null;
  media_type: string | null;
  quoted_message_id: string | null;


  status?: string | null;





  filename?: string | null;
}

/** Bridge `timestamp` → ISO-8601. Tolerates RFC3339/datetime strings and epoch seconds/millis ints. */
export function normalizeTs(raw: string | number | null | undefined): string {
  if (raw == null || raw === "") return nowIso();
  if (typeof raw === "number" || /^\d+$/.test(String(raw))) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) {

      return new Date(n < 1e12 ? n * 1000 : n).toISOString();
    }
  }
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? nowIso() : d.toISOString();
}

/** Open the bridge DB READ-ONLY. Clean AppError when the file is absent (bridge not stood up). */
async function openBridge(store: Store): Promise<Database> {
  const path = await settingFor(store, "whatsapp_db_path");
  const resolved = expandHome(path);
  if (!existsSync(resolved)) {
    throw new AppError(
      `cannot read WhatsApp bridge DB at ${path} (set config whatsapp_db_path, and run the bridge so it creates messages.db)`,
    );
  }
  return new Database(resolved, { readonly: true });
}

/**
 * Upsert one bridge message, deduped on (chat_jid, id). Returns whether a NEW row landed. Only on a new
 * row do we maintain whatsapp_fts (by hand, via the row's implicit rowid — no triggers) and mirror an
 * `event` (source='whatsapp'). The sender is enriched to a person_id when their whatsapp_jid is
 * registered (enrichment only — an unmapped sender, incl. @lid, still lands with person_id NULL).
 */
async function ingestMessage(
  tx: Store,
  r: BridgeRow,
  lidMap: Map<string, string>,
): Promise<boolean> {












  const chatJid = canonicalJid(r.chat_jid, lidMap);



  const chatName = chatJid !== r.chat_jid && r.chat_name === jidLocalPart(r.chat_jid) ? null : r.chat_name;

  const existing = (await tx.q
    .select({
      id: tx.t.whatsappMessage.id,
      status: tx.t.whatsappMessage.status,
      is_from_me: tx.t.whatsappMessage.is_from_me,
    })
    .from(tx.t.whatsappMessage)
    .where(and(eq(tx.t.whatsappMessage.chat_jid, chatJid), eq(tx.t.whatsappMessage.id, r.id)))
    .limit(1)) as Array<{ id: string; status: string | null; is_from_me: number | null }>;
  if (existing.length > 0) {




    const stored = existing[0]!;
    if (receiptAdvances(stored.status, readBool(stored.is_from_me), r.status)) {
      await tx.q
        .update(tx.t.whatsappMessage)
        .set({ status: r.status })
        .where(and(eq(tx.t.whatsappMessage.chat_jid, chatJid), eq(tx.t.whatsappMessage.id, r.id)));
    }
    return false;
  }

  const isoTs = normalizeTs(r.timestamp);


  const senderForPerson = r.sender_jid ? canonicalJid(r.sender_jid, lidMap) : null;
  const person = senderForPerson ? await resolvePersonFor(tx, senderForPerson) : null;




  const isFromMe = readBool(r.is_from_me) ? 1 : 0;




  const quotedMessageId =
    r.media_type === "reaction" && r.filename ? r.filename : (r.quoted_message_id ?? null);

  await tx.q.insert(tx.t.whatsappMessage).values({
    id: r.id,
    chat_jid: chatJid,
    chat_name: chatName ?? null,
    sender_jid: r.sender_jid ?? null,
    content: r.content ?? null,
    ts: isoTs,
    is_from_me: isFromMe,
    media_type: r.media_type ?? null,
    quoted_message_id: quotedMessageId,
    person_id: person?.id ?? null,
    raw: JSON.stringify(r),






    status: isFromMe ? (r.status ?? "sent") : null,
    created_at: nowIso(),
  });







  await recordEventFor(tx, {
    ts: isoTs,
    source: "whatsapp",
    type: isFromMe ? "sent" : "message",
    actor: r.sender_jid,
    payload: {
      chat_jid: chatJid,
      chat_name: chatName ?? null,
      id: r.id,
      is_from_me: isFromMe,
      media_type: r.media_type ?? null,
      person_id: person?.id ?? null,
    },
  });
  return true;
}

export interface WhatsappSyncResult {
  messages: number;
  ingested: number;
  events: number;
  capped: boolean;
  cursor: string | null;
  /** `@lid` duplicate rows folded onto their canonical chat this run (312). Zero on a healthy store. */
  folded: number;
}

/** What one fold pass did. Both halves are reported because they are different repairs (312). */
export interface LidFoldResult {
  /** `@lid` rows deleted because the canonical chat already held that exact message id. */
  removed: number;
  /** `@lid` rows re-keyed onto the canonical chat because no twin existed there. */
  rekeyed: number;
}

/**
 * Fold `@lid` chat rows onto their canonical `<phone>@s.whatsapp.net` chat (312).
 *
 * Canonicalizing at ingest stops NEW duplicates, but it cannot undo the ones already stored, and those do
 * not age out: they sit in the feed forever, doubling a conversation. So a fold pass runs with each sync —
 * it touches ONLY rows whose chat_jid ends in `@lid` and whose lid resolves in the bridge's map, so on a
 * healthy store it is a single indexed lookup that finds nothing.
 *
 * Two different repairs, and the distinction matters. When the canonical chat ALREADY holds that message
 * id, the `@lid` row is a true duplicate and is deleted (with its hand-maintained FTS entry, since there
 * are no triggers in this repo). When it does not, the `@lid` row is the ONLY copy of that message and is
 * re-keyed instead — deleting it would lose a message, and its rowid does not change, so its FTS entry
 * stays valid.
 *
 * Unmapped `@lid` chats are left completely alone: a wrong fold merges two people's conversations, which
 * is far worse than a duplicate row.
 */
export async function foldLidChats(
  store: Store,
  lidMap: Map<string, string>,
): Promise<LidFoldResult> {
  const out: LidFoldResult = { removed: 0, rekeyed: 0 };
  if (lidMap.size === 0) return out;


  const lidRows = (await store.q
    .select({ chat_jid: store.t.whatsappMessage.chat_jid, id: store.t.whatsappMessage.id })
    .from(store.t.whatsappMessage)
    .where(sql`${store.t.whatsappMessage.chat_jid} LIKE '%@lid'`)) as Array<{
    chat_jid: string;
    id: string;
  }>;
  if (lidRows.length === 0) return out;

  for (const row of lidRows) {
    const canon = canonicalJid(row.chat_jid, lidMap);
    if (canon === row.chat_jid) continue;
    const twin = (await store.q
      .select({ id: store.t.whatsappMessage.id })
      .from(store.t.whatsappMessage)
      .where(and(eq(store.t.whatsappMessage.chat_jid, canon), eq(store.t.whatsappMessage.id, row.id)))
      .limit(1)) as Array<{ id: string }>;
    await store.txn("replace the whatsapp message", async (tx) => {
      if (twin.length > 0) {




        await tx.q
          .delete(tx.t.whatsappMessage)
          .where(
            and(
              eq(tx.t.whatsappMessage.chat_jid, row.chat_jid),
              eq(tx.t.whatsappMessage.id, row.id),
            ),
          );
        out.removed += 1;
      } else {


        await tx.q
          .update(tx.t.whatsappMessage)
          .set({
            chat_jid: canon,
            chat_name: sql`CASE WHEN chat_name = ${jidLocalPart(row.chat_jid)} THEN NULL ELSE chat_name END`,
          })
          .where(
            and(
              eq(tx.t.whatsappMessage.chat_jid, row.chat_jid),
              eq(tx.t.whatsappMessage.id, row.id),
            ),
          );
        out.rekeyed += 1;
      }
    });
  }
  return out;
}

export interface WhatsappSyncOpts {
  /** Bridge handle override (tests inject a fixture DB; runtime opens whatsapp_db_path read-only). */
  bridge?: Database | undefined;
  /** Ignore the cursor and pull from the start (still bounded by --max). */
  backfill?: boolean | undefined;
  /** Lower bound from a `--since` instant (ISO / YYYY-MM-DD / "-Nd"). Overrides the cursor. */
  since?: string | undefined;
  /** Lower bound as "the last N days". Overrides the cursor. */
  days?: number | undefined;
  /** Hard cap on messages ingested this run (default DEFAULT_MAX_MESSAGES). */
  max?: number | undefined;
  /**
   * Contacts DB override (the bridge's whatsapp.db) for the lid↔pn map used to canonicalize `@lid`
   * senders before person-enrichment (164). Tests inject a fixture; at runtime (no injected bridge) the
   * configured whatsapp.db is read. When a fixture bridge is injected without this, canonicalization is
   * skipped (empty map) so ingest tests stay hermetic and never touch a real DB.
   */
  contacts?: Database | undefined;
}

/** Resolve the effective lower bound (bridge timestamp compare): --since > --days > cursor (unless backfill). */
async function resolveLowerBound(store: Store, opts: WhatsappSyncOpts): Promise<string | null> {
  if (opts.since) return normalizeSince(opts.since);
  if (typeof opts.days === "number" && Number.isFinite(opts.days) && opts.days > 0) {
    return new Date(Date.now() - opts.days * 24 * 3600 * 1000).toISOString();
  }
  if (opts.backfill) return null;
  return getCursorFor(store, CURSOR_KEY);
}

/**
 * Ingest WhatsApp messages from the read-only bridge DB into whatsapp_message (+FTS + event mirror).
 * Bounded (--since/--days) and capped (--max); ordered oldest-first so a capped run advances the cursor
 * and the next run resumes. Idempotent on (chat_jid, id). The bridge handle is injectable (tests pass a
 * fixture DB and never touch a real bridge); at runtime it is opened read-only from whatsapp_db_path.
 */
export async function syncWhatsapp(
  store: Store,
  opts: WhatsappSyncOpts = {},
): Promise<WhatsappSyncResult> {
  const bridge = opts.bridge ?? (await openBridge(store));
  const ownsBridge = !opts.bridge;
  const max = opts.max && opts.max > 0 ? opts.max : DEFAULT_MAX_MESSAGES;
  const cursor = await getCursorFor(store, CURSOR_KEY);
  const lowerBound = await resolveLowerBound(store, opts);



  const lidMap = opts.contacts
    ? await loadLidMap(store, { contacts: opts.contacts })
    : ownsBridge
      ? await loadLidMap(store)
      : new Map<string, string>();

  try {



    const bridgeCols = bridge.query("PRAGMA table_info(messages)").all() as { name: string }[];
    const bridgeHasStatus = bridgeCols.some((c) => c.name === "status");
    const statusSelect = bridgeHasStatus ? "m.status AS status" : "NULL AS status";


    const bridgeHasFilename = bridgeCols.some((c) => c.name === "filename");
    const filenameSelect = bridgeHasFilename ? "m.filename AS filename" : "NULL AS filename";

    const params: (string | number)[] = [];
    let where = "";
    if (lowerBound) {
      where = "WHERE m.timestamp > ?";
      params.push(lowerBound);
    }
    params.push(max);

    const rows = bridge
      .query(
        `SELECT m.id AS id, m.chat_jid AS chat_jid, c.name AS chat_name, m.sender AS sender_jid,
                m.content AS content, m.timestamp AS timestamp, m.is_from_me AS is_from_me,
                m.media_type AS media_type, m.quoted_message_id AS quoted_message_id, ${statusSelect}, ${filenameSelect}
         FROM messages m
         LEFT JOIN chats c ON c.jid = m.chat_jid
         ${where}
         ORDER BY m.timestamp ASC
         LIMIT ?`,
      )
      .all(...params) as BridgeRow[];

    let ingested = 0;
    let maxTs = cursor;
    for (const r of rows) {
      const landed = await store.txn("record the whatsapp message", (tx) =>
        ingestMessage(tx, r, lidMap),
      );
      if (landed) ingested++;
      const ts = r.timestamp == null ? null : String(r.timestamp);





      if (ts && bridgeTsLaterThan(ts, maxTs)) maxTs = ts;
    }

    if (maxTs && maxTs !== cursor) await setCursorFor(store, CURSOR_KEY, maxTs);



    const fold = await foldLidChats(store, lidMap);





    if (bridgeHasStatus) await sweepReceipts(store, bridge, lidMap);

    return {
      messages: rows.length,
      ingested,
      events: ingested,
      capped: rows.length >= max,
      cursor: maxTs,
      folded: fold.removed + fold.rekeyed,
    };
  } finally {
    if (ownsBridge) bridge.close();
  }
}

/**
 * Sweep the bridge's outbound receipts for the last `RECEIPT_SWEEP_HOURS` and advance any row already
 * stored (1936). The cursor select walks forward by timestamp, so once the cursor passes a message the
 * receipt that arrives for it later is never re-read — which is why receipts "rarely" reached a stored
 * row. This pass never inserts (a receipt for a message we never stored is not ours to create) and never
 * moves the cursor; it only applies the same forward-only rule as `ingestMessage`.
 *
 * The lower bound is written in the bridge's own optional-fraction RFC3339 shape (the same `toISOString()`
 * that `--since`/`--days` pass through `resolveLowerBound`), so the string compare against the bridge's
 * own `messages.timestamp` column stays meaningful. A bridge without the 186a `status` column is skipped
 * by the caller.
 */
async function sweepReceipts(
  store: Store,
  bridge: Database,
  lidMap: Map<string, string>,
): Promise<void> {
  const since = new Date(Date.now() - RECEIPT_SWEEP_HOURS * 3600 * 1000).toISOString();



  const rows = bridge
    .query(
      `SELECT m.id AS id, m.chat_jid AS chat_jid, m.status AS status
       FROM messages m
       WHERE m.is_from_me = 1 AND m.status IS NOT NULL AND m.timestamp >= ?
       ORDER BY m.timestamp ASC`,
    )
    .all(since) as Array<{ id: string; chat_jid: string; status: string | null }>;
  if (rows.length === 0) return;




  const storedRows = (await store.q
    .select({
      id: store.t.whatsappMessage.id,
      chat_jid: store.t.whatsappMessage.chat_jid,
      status: store.t.whatsappMessage.status,
      is_from_me: store.t.whatsappMessage.is_from_me,
    })
    .from(store.t.whatsappMessage)
    .where(
      and(
        eq(store.t.whatsappMessage.is_from_me, 1),
        gte(store.t.whatsappMessage.ts, since),
      ),
    )) as Array<{
    id: string;
    chat_jid: string;
    status: string | null;
    is_from_me: number | null;
  }>;
  const key = (chatJid: string, id: string) => `${chatJid}\u0000${id}`;
  const stored = new Map(storedRows.map((r) => [key(r.chat_jid, r.id), r]));

  for (const r of rows) {
    const chatJid = canonicalJid(r.chat_jid, lidMap);
    const found = stored.get(key(chatJid, r.id));
    if (!found) continue;
    if (!receiptAdvances(found.status, readBool(found.is_from_me), r.status)) continue;
    await store.q
      .update(store.t.whatsappMessage)
      .set({ status: r.status })
      .where(and(eq(store.t.whatsappMessage.chat_jid, chatJid), eq(store.t.whatsappMessage.id, r.id)));
  }
}

/** How far a bridge row's timestamp may sit from the send instant and still be the message we just sent. */
const SENT_PICKUP_WINDOW_MS = 5000;

/**
 * Bridge `timestamp` → epoch millis, or null when it is absent or unparseable. Deliberately does NOT fall
 * back to "now" the way normalizeTs does: for the send-time pickup an unreadable timestamp must never
 * masquerade as "just sent" and drag in the wrong row. Pure.
 */
function bridgeTsMs(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number" || /^\d+$/.test(String(raw))) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n;
  }
  const ms = Date.parse(String(raw));
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Is `candidate` a LATER instant than `current` (1936)? Both are bridge timestamps; a value that does not
 * parse never replaces one that does, and when nothing is stored yet any parsed value wins. Pure.
 */
function bridgeTsLaterThan(candidate: string, current: string | null): boolean {
  const cMs = bridgeTsMs(candidate);
  if (cMs == null) return false;
  const curMs = current == null ? null : bridgeTsMs(current);
  if (curMs == null) return true;
  return cMs > curMs;
}

export interface JustSentOpts {
  /** The chat the message went to. Canonicalized here, so an `@lid` target still matches the stored row. */
  chatJid: string;
  /** The exact body that was sent — matched against the bridge row's content. */
  content: string;
  /** ob 1683: the `media_type` the bridge stores for a sent attachment (`image` | `document`); narrows the match. */
  mediaType?: string | undefined;
  /** `Date.now()` captured around the send; the centre of the match window. */
  sentAt: number;
  /** Bridge handle override (tests inject a fixture; runtime opens whatsapp_db_path read-only). */
  bridge?: Database | undefined;
  /** Contacts DB override (tests inject a fixture; runtime derives whatsapp_contacts_db_path). */
  contacts?: Database | undefined;
}

/**
 * Pick up the row the bridge has JUST written for a message ob sent, and ingest it exactly as sync would
 * (#120). The bridge's `POST /api/send` response carries no message id, but the bridge persists the
 * message into its own messages.db (with the real id) BEFORE it answers — so a read-only read straight
 * after a successful send recovers the TRUE bridge id, and the row ob stores carries the same
 * (chat_jid, id) the 60s sync will later see. It reuses `ingestMessage`, so the row, its FTS entry and its
 * event mirror are exactly what sync writes; the unique index then makes that later sync a no-op rather
 * than a duplicate, and because the id never changes it collapses onto the same bubble under the
 * dashboard's id-keyed thread merge.
 *
 * THE SAFETY VALVE: the match is deliberately narrow — the resolved chat jid, `is_from_me = 1`, an exact
 * content match, and a bridge timestamp within a few seconds of the send. When that is AMBIGUOUS (two
 * identical messages to the same chat inside the window) or finds NOTHING (bridge DB absent/unreadable,
 * clock skew, an unexpected timestamp format), it inserts NOTHING and returns null instead of guessing.
 * The 60s sync then backfills the row exactly as it does today, so the worst case is the delay we already
 * have — never a wrong id, never a second bubble. Never throws: a send must not fail over the pickup.
 *
 * Returns the bridge message id when a row was picked up, else null.
 */
export async function ingestJustSentMessage(
  store: Store,
  opts: JustSentOpts,
): Promise<string | null> {
  const ownsBridge = !opts.bridge;
  let bridge: Database | null = null;
  try {
    bridge = opts.bridge ?? (await openBridge(store));
    const lidMap = opts.contacts
      ? await loadLidMap(store, { contacts: opts.contacts })
      : ownsBridge
        ? await loadLidMap(store)
        : new Map<string, string>();


    const target = canonicalJid(opts.chatJid, lidMap);



    const bridgeCols = bridge.query("PRAGMA table_info(messages)").all() as { name: string }[];
    const statusSelect = bridgeCols.some((c) => c.name === "status")
      ? "m.status AS status"
      : "NULL AS status";
    const filenameSelect = bridgeCols.some((c) => c.name === "filename")
      ? "m.filename AS filename"
      : "NULL AS filename";

    const candidates = bridge
      .query(
        `SELECT m.id AS id, m.chat_jid AS chat_jid, c.name AS chat_name, m.sender AS sender_jid,
                m.content AS content, m.timestamp AS timestamp, m.is_from_me AS is_from_me,
                m.media_type AS media_type, m.quoted_message_id AS quoted_message_id, ${statusSelect}, ${filenameSelect}
         FROM messages m
         LEFT JOIN chats c ON c.jid = m.chat_jid
         WHERE m.chat_jid = ? AND m.is_from_me = 1 AND COALESCE(m.content, '') = ?
           ${opts.mediaType ? "AND m.media_type = ?" : ""}
         ORDER BY m.timestamp DESC
         LIMIT 3`,
      )
      .all(target, opts.content, ...(opts.mediaType ? [opts.mediaType] : [])) as BridgeRow[];

    const inWindow = candidates.filter((r) => {
      const ms = bridgeTsMs(r.timestamp);
      return ms != null && Math.abs(ms - opts.sentAt) <= SENT_PICKUP_WINDOW_MS;
    });

    if (inWindow.length !== 1) return null;

    const row = inWindow[0]!;
    await store.txn("record the whatsapp message", (tx) => ingestMessage(tx, row, lidMap));
    return row.id;
  } catch {
    return null;
  } finally {
    if (bridge && ownsBridge) bridge.close();
  }
}



export interface WhatsappHit {
  id: string;
  chat_jid: string;
  chat_name: string | null;
  sender_jid: string | null;
  content: string | null;
  ts: string | null;
  is_from_me: number | null;
  person_id: number | null;
  media_type: string | null;
  quoted_message_id: string | null;
  transcript: string | null;
  status: string | null;
  media_desc: string | null;
}

const HIT_COLUMNS = (t: Store["t"]) =>
  ({
    id: t.whatsappMessage.id,
    chat_jid: t.whatsappMessage.chat_jid,
    chat_name: t.whatsappMessage.chat_name,
    sender_jid: t.whatsappMessage.sender_jid,
    content: t.whatsappMessage.content,
    ts: t.whatsappMessage.ts,
    is_from_me: t.whatsappMessage.is_from_me,
    person_id: t.whatsappMessage.person_id,
    media_type: t.whatsappMessage.media_type,
    quoted_message_id: t.whatsappMessage.quoted_message_id,
    transcript: t.whatsappMessage.transcript,
    status: t.whatsappMessage.status,
    media_desc: t.whatsappMessage.media_desc,
  }) as const;

/**
 * Search ingested WhatsApp message content.
 *
 * ob 322's translator against the `search_vec` tsvector column, with the pg_trgm substring clause running
 * only when the word match found nothing. 336: the haystack is content + transcript + media_desc, so a
 * voice note or an image description is searchable the same way typed text is.
 *
 * `ts` is NOT NULL on this table, so the DESC ordering has no nullable column for Postgres to sort NULLS
 * FIRST; `id` breaks ties.
 */
export async function searchWhatsapp(
  store: Store,
  query: string,
  limit = 20,
): Promise<WhatsappHit[]> {
  const { whatsappSearch, runSearch } = await import("../../../../apps/cli/src/db/pg/search.ts");
  return runSearch(whatsappSearch(query), (where) =>
    store.q
      .select(HIT_COLUMNS(store.t))
      .from(store.t.whatsappMessage)
      .where(where)
      .orderBy(desc(store.t.whatsappMessage.ts), desc(store.t.whatsappMessage.id))
      .limit(limit),
  ) as Promise<WhatsappHit[]>;
}

/**
 * One rendered thread message (168): a WhatsappHit plus a resolved author `sender` label and a compact
 * `preview`. `sender` is "you" for outbound, else the resolved person / whatsmeow-contact name, else the
 * chat name, else a shortened jid — never a raw phone number. `chat_jid` carries the CANONICAL jid.
 */
export interface ThreadItem extends WhatsappHit {
  /** Author label: "you" (outbound) → resolved name → chat_name → shortened jid. */
  sender: string;
  /** Truncated single-line preview of the content (null for media / empty bodies). */
  preview: string | null;
}

export interface ThreadForChatOpts {
  /** Max messages returned (the most-recent window). Defaults to 20. */
  limit?: number;
  /** Paging cursor (193): return only messages STRICTLY OLDER than this ts (keyset "load earlier"). */
  before?: string;
  /** Contacts DB override (tests inject a fixture; runtime derives whatsapp_contacts_db_path). */
  contacts?: Database;
}

/** A single page of a chat thread (193): the batch (oldest → newest) plus whether older messages remain. */
export interface ThreadPage {
  items: ThreadItem[];
  /** True when messages older than the oldest returned still exist — the "load earlier" button stays. */
  hasMore: boolean;
}

/** Collapse window: identical copies of one message under a phone-jid + its `@lid` land within ~1s (174). */
const THREAD_DEDUP_WINDOW_MS = 1000;

/**
 * Neutral label for a group message with no attributable sender — an empty sender, or a `sender_jid`
 * that is the GROUP's own jid (196). Rendered instead of the raw group id, which is not a person.
 */
const GROUP_UNKNOWN_SENDER = "unknown";

/** Normalize a body for dup comparison: trim + collapse internal whitespace runs to a single space. Pure. */
function normalizeForDedup(content: string | null): string {
  return (content ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Dedupe the phone-jid + `@lid` copies WhatsApp logs of the SAME message within a unified thread (174).
 * Two rows collapse only when they share `is_from_me`, fall within ~1s of each other, AND are the same
 * message — either the same bridge `id` (covers media with empty bodies) or the same NON-EMPTY normalized
 * `content`. The survivor is the preferred copy: one whose sender resolves to a real name, then the
 * phone-jid over the `@lid`. Genuinely-distinct messages (different content/id, or > ~1s apart) are never
 * collapsed. Survivors keep their input order. Pure aside from the injected name-resolution probe.
 */
function dedupeThreadRows(
  rows: WhatsappHit[],
  senderResolvesName: (m: WhatsappHit) => boolean,
): WhatsappHit[] {
  const isLid = (m: WhatsappHit) =>
    (m.sender_jid ?? "").endsWith("@lid") || m.chat_jid.endsWith("@lid");

  const score = (m: WhatsappHit) => (senderResolvesName(m) ? 2 : 0) + (isLid(m) ? 0 : 1);

  const kept: WhatsappHit[] = [];
  for (const r of rows) {
    const rMs = Date.parse(r.ts ?? "");
    const rNorm = normalizeForDedup(r.content);
    const idx = kept.findIndex((k) => {
      if (k.is_from_me !== r.is_from_me) return false;
      const kMs = Date.parse(k.ts ?? "");
      const within =
        Number.isNaN(rMs) || Number.isNaN(kMs)
          ? (k.ts ?? "") === (r.ts ?? "")
          : Math.abs(kMs - rMs) <= THREAD_DEDUP_WINDOW_MS;
      if (!within) return false;
      return k.id === r.id || (rNorm !== "" && rNorm === normalizeForDedup(k.content));
    });
    if (idx === -1) kept.push(r);
    else if (score(r) > score(kept[idx]!)) kept[idx] = r;
  }
  return kept;
}

/**
 * The recent thread for a single chat, ordered OLDEST → NEWEST (chronological, ready to render as a
 * transcript). Fetches the most-recent `limit` rows then reverses, so a long history stays bounded.
 * Backs BOTH the Claude-suggested-reply context (104) and the dashboard thread panel (168).
 *
 * The `chatJid` is CANONICALIZED (164): an `@lid` privacy-id chat and its `<phone>@s.whatsapp.net` chat
 * are unified — every raw chat_jid that canonicalizes to the same target is pulled into one thread, and
 * every returned row carries the canonical `chat_jid`. Each row also carries a resolved `sender` label
 * ("you" for outbound, else the person/contact/chat name) and a compact `preview`. An unknown chat (no
 * matching messages) returns []. Names resolve read-only from the person registry + whatsmeow contacts;
 * an absent contacts DB degrades gracefully (chat_name / shortened jid), never a crash.
 *
 * 193: a `before` cursor pages UPWARD — the returned batch is the newest `limit` messages STRICTLY older
 * than `before` (the oldest currently-loaded message's ts), and `hasMore` reports whether even-older
 * messages remain so the "load earlier" button can stay. Omitting `before` returns the most-recent window.
 */
export async function threadPageForChat(
  store: Store,
  chatJid: string,
  opts: ThreadForChatOpts = {},
): Promise<ThreadPage> {
  const limit = opts.limit && opts.limit > 0 ? opts.limit : 20;



  const injectedContacts = opts.contacts;
  const handle = injectedContacts ?? (await openContactsDb(store));
  const lidMap = handle ? await loadLidMap(store, { contacts: handle }) : new Map<string, string>();
  const contactNames = handle
    ? await loadContactNames(store, { contacts: handle })
    : new Map<string, string>();
  if (handle && !injectedContacts) handle.close();




  const target = canonicalJid(chatJid, lidMap);
  const distinct = (await store.q
    .selectDistinct({ chat_jid: store.t.whatsappMessage.chat_jid })
    .from(store.t.whatsappMessage)) as { chat_jid: string }[];
  const rawJids = distinct
    .map((d) => d.chat_jid)
    .filter((j) => isConversationJid(j) && canonicalJid(j, lidMap) === target);
  if (rawJids.length === 0) return { items: [], hasMore: false };





  const inScope = opts.before
    ? and(
        inArray(store.t.whatsappMessage.chat_jid, rawJids),
        lt(store.t.whatsappMessage.ts, opts.before),
      )
    : inArray(store.t.whatsappMessage.chat_jid, rawJids);


  const rows = (await store.q
    .select(HIT_COLUMNS(store.t))
    .from(store.t.whatsappMessage)
    .where(inScope)
    .orderBy(desc(store.t.whatsappMessage.ts), desc(store.t.whatsappMessage.id))
    .limit(limit * 2)) as WhatsappHit[];


  const persons = await listPersonsFor(store);
  const nameById = new Map(persons.map((p) => [p.id, p.real_name]));
  const nameByJid = new Map(
    persons.filter((p) => p.whatsapp_jid).map((p) => [p.whatsapp_jid as string, p.real_name]),
  );

  /** True when a row's (inbound) sender resolves to a real person/contact name — not a jid fallback. */
  const senderResolvesName = (m: WhatsappHit): boolean => {
    if (m.person_id != null && nameById.has(m.person_id)) return true;
    const canonSender = m.sender_jid ? canonicalJid(m.sender_jid, lidMap) : null;
    if (canonSender) {
      if (nameByJid.get(canonSender)?.trim()) return true;
      if (contactNames.get(canonSender)?.trim()) return true;
    }
    return false;
  };

  const deduped = dedupeThreadRows(rows, senderResolvesName);
  deduped.reverse();
  const windowed = deduped.slice(-limit);







  const senderLabel = (m: WhatsappHit): string => {
    if (readBool(m.is_from_me)) return "you";
    if (m.person_id != null && nameById.has(m.person_id)) return nameById.get(m.person_id)!;
    const canonSender = m.sender_jid ? canonicalJid(m.sender_jid, lidMap) : null;
    if (canonSender) {
      const byJid = nameByJid.get(canonSender);
      if (byJid?.trim()) return byJid.trim();
      const contact = contactNames.get(canonSender);
      if (contact?.trim()) return contact.trim();
    }
    if (m.chat_jid.endsWith("@g.us")) {




      if (!m.sender_jid || shortJid(m.sender_jid) === shortJid(m.chat_jid)) return GROUP_UNKNOWN_SENDER;
      return shortJid(m.sender_jid);
    }
    return m.chat_name?.trim() || shortJid(m.sender_jid ?? m.chat_jid);
  };




  const oldestTs = windowed[0]?.ts ?? null;
  const older =
    oldestTs == null
      ? []
      : ((await store.q
          .select({ id: store.t.whatsappMessage.id })
          .from(store.t.whatsappMessage)
          .where(
            and(
              inArray(store.t.whatsappMessage.chat_jid, rawJids),
              lt(store.t.whatsappMessage.ts, oldestTs),
            ),
          )
          .limit(1)) as Array<{ id: string }>);
  const hasMore = older.length > 0;

  const items = windowed.map((m) => ({
    ...m,
    chat_jid: target,
    sender: senderLabel(m),
    preview: messagePreview(m.content),
  }));
  return { items, hasMore };
}

/**
 * Backward-compatible view over {@link threadPageForChat}: just the batch (oldest → newest), dropping the
 * paging metadata. Backs the Claude-suggested-reply context (104), which needs only the messages.
 */
export async function threadForChat(
  store: Store,
  chatJid: string,
  opts: ThreadForChatOpts = {},
): Promise<ThreadItem[]> {
  return (await threadPageForChat(store, chatJid, opts)).items;
}

/** Most-recent ingested WhatsApp messages (optionally within a [since, until] window). */
export async function recentWhatsapp(
  store: Store,
  opts: { since?: string | undefined; until?: string | undefined; limit?: number | undefined } = {},
): Promise<WhatsappHit[]> {
  const conds = [];
  if (opts.since) conds.push(gte(store.t.whatsappMessage.ts, opts.since));
  if (opts.until) conds.push(lte(store.t.whatsappMessage.ts, opts.until));
  return (await store.q
    .select(HIT_COLUMNS(store.t))
    .from(store.t.whatsappMessage)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(desc(store.t.whatsappMessage.ts), desc(store.t.whatsappMessage.id))
    .limit(opts.limit ?? 20)) as WhatsappHit[];
}









const PREVIEW_MAX = 200;

/** Truncate a message body to a compact single-value preview. Pure. */
export function messagePreview(content: string | null): string | null {
  if (content == null) return null;
  const trimmed = content.trim();
  if (!trimmed) return null;
  if (trimmed.length <= PREVIEW_MAX) return trimmed;
  return trimmed.slice(0, PREVIEW_MAX - 1).trimEnd() + "…";
}

/** The chat/local part of a jid ("2782…@s.whatsapp.net" → "2782…"). A last-resort label. Pure. */
function shortJid(jid: string): string {
  return jid.split("@")[0] || jid;
}

/**
 * The BARE local part of a jid — the phone/id before any `:device` suffix AND the `@server`
 * ("27…:12@s.whatsapp.net" → "27…"). Used to compare an account's own jid (which may carry a device
 * suffix) against a plain chat jid. Pure.
 */
export function jidLocalPart(jid: string): string {
  const local = jid.split("@")[0] ?? jid;
  return local.split(":")[0] ?? local;
}

/**
 * Is this jid a real conversation (175)? WhatsApp Status (`status@broadcast`) and broadcast lists are
 * logged as chats but aren't conversations — any jid ending in `@broadcast` is excluded from the feed +
 * thread view (read-side only; the rows stay ingested). Groups (`@g.us`), phone-jids
 * (`@s.whatsapp.net`) and privacy ids (`@lid`) are all real conversations. Pure.
 */
export function isConversationJid(jid: string): boolean {
  return !jid.endsWith("@broadcast");
}

/** One `whatsmeow_contacts` row (the bridge's own address book, sibling of messages.db). */
interface WhatsmeowContact {
  their_jid: string;
  first_name: string | null;
  full_name: string | null;
  push_name: string | null;
  business_name: string | null;
}

/** Pick the best whatsmeow contact name: full_name → push_name → business_name → first_name. Pure. */
function pickContactName(c: WhatsmeowContact): string | null {
  return (
    c.full_name?.trim() ||
    c.push_name?.trim() ||
    c.business_name?.trim() ||
    c.first_name?.trim() ||
    null
  );
}

/** Resolve the contacts DB path: the explicit config, else the `whatsapp.db` sibling of whatsapp_db_path. */
async function contactsDbPath(store: Store): Promise<string> {
  const explicit = (await settingFor(store, "whatsapp_contacts_db_path")).trim();
  if (explicit) return expandHome(explicit);
  const msgPath = expandHome(await settingFor(store, "whatsapp_db_path"));
  return join(dirname(msgPath), "whatsapp.db");
}

/** Open the bridge's `whatsapp.db` (contacts + lid map) READ-ONLY. Returns null if absent/unopenable. */
async function openContactsDb(store: Store): Promise<Database | null> {
  const path = await contactsDbPath(store);
  if (!existsSync(path)) return null;
  try {
    return new Database(path, { readonly: true });
  } catch {
    return null;
  }
}

/**
 * Build a `their_jid → display name` map from the bridge's `whatsmeow_contacts` table, READ-ONLY. The
 * handle is injectable (tests pass a fixture; runtime opens whatsapp_contacts_db_path read-only). If the
 * DB is absent, unopenable, or missing the table, returns an empty/partial map — never throws (name
 * resolution then falls back to chat_name/jid).
 */
export async function loadContactNames(
  store: Store,
  opts: { contacts?: Database } = {},
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const injected = opts.contacts;
  const handle = injected ?? (await openContactsDb(store));
  if (!handle) return map;
  try {
    const rows = handle
      .query(
        `SELECT their_jid, first_name, full_name, push_name, business_name FROM whatsmeow_contacts`,
      )
      .all() as WhatsmeowContact[];
    for (const r of rows) {
      const name = pickContactName(r);
      if (r.their_jid && name) map.set(r.their_jid, name);
    }
  } catch {

  } finally {
    if (!injected) handle.close();
  }
  return map;
}

/** One `whatsmeow_lid_map` row — the bridge's LID (privacy id) ↔ phone-number index (164). */
interface WhatsmeowLidRow {
  lid: string | null;
  pn: string | null;
}

/**
 * Build a `lid → phone-number` map (both stored as bare local parts) from the bridge's
 * `whatsmeow_lid_map` table, READ-ONLY. Same graceful contract as loadContactNames: an absent DB, an
 * unopenable handle, or a missing table yields an empty map — never throws. Values are normalised to the
 * local part (any `@…` server suffix stripped) so canonicalJid can rebuild the phone-jid regardless of
 * whether the bridge stores bare numbers or full jids.
 */
export async function loadLidMap(
  store: Store,
  opts: { contacts?: Database } = {},
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const injected = opts.contacts;
  const handle = injected ?? (await openContactsDb(store));
  if (!handle) return map;
  try {
    const rows = handle.query(`SELECT lid, pn FROM whatsmeow_lid_map`).all() as WhatsmeowLidRow[];
    for (const r of rows) {
      if (!r.lid || !r.pn) continue;
      const lidLocal = String(r.lid).split("@")[0];
      const pnLocal = String(r.pn).split("@")[0];
      if (lidLocal && pnLocal) map.set(lidLocal, pnLocal);
    }
  } catch {

  } finally {
    if (!injected) handle.close();
  }
  return map;
}

/**
 * Canonicalize a jid so a contact's `<lid>@lid` privacy-id and their `<phone>@s.whatsapp.net` jid resolve
 * to the SAME key. For a `@lid` jid, look up its local part in the lid map → if found, return
 * `<pn>@s.whatsapp.net`; otherwise (unmapped @lid, or any non-@lid jid) return the jid unchanged. Pure.
 */
export function canonicalJid(chatJid: string, lidMap: Map<string, string>): string {
  if (!chatJid.endsWith("@lid")) return chatJid;
  const lidLocal = chatJid.slice(0, -"@lid".length);
  const pn = lidMap.get(lidLocal);
  return pn ? `${pn}@s.whatsapp.net` : chatJid;
}

/**
 * The account owner's OWN jid local part(s) — read from the bridge's `whatsmeow_contacts.our_jid` column
 * (every contact row records which account it belongs to). This is how ob knows "my own number" WITHOUT a
 * hand-set config: the Note-to-Self chat (chat_jid == the owner's own jid) is dropped from the journal by
 * matching its canonical jid against this set. READ-ONLY, injectable (tests pass a
 * fixture), and GRACEFUL — an absent/unreadable contacts DB, or a bridge with no such table/column,
 * yields an EMPTY set (nothing is treated as self), never a throw. Values are normalised to the bare local
 * part (jidLocalPart) so an owner device-jid (`27…:12@s.whatsapp.net`) still matches the Note-to-Self chat
 * jid (`27…@s.whatsapp.net`).
 */
export async function loadOwnJids(
  store: Store,
  opts: { contacts?: Database } = {},
): Promise<Set<string>> {
  const out = new Set<string>();
  const injected = opts.contacts;
  const handle = injected ?? (await openContactsDb(store));
  if (!handle) return out;
  try {
    const rows = handle
      .query(`SELECT DISTINCT our_jid FROM whatsmeow_contacts`)
      .all() as { our_jid: string | null }[];
    for (const r of rows) {
      const local = r.our_jid ? jidLocalPart(r.our_jid) : "";
      if (local) out.add(local);
    }
  } catch {

  } finally {
    if (!injected) handle.close();
  }
  return out;
}
/**
 * Resolve a chat's display label. Order: person.real_name → whatsmeow contact (full/push/business/first,
 * already collapsed into `contactName`) → messages.db chat_name → shortened jid. Groups (`@g.us`) prefer
 * their chat_name (the group name). Pure.
 */
export function resolveChatName(a: {
  chatJid: string;
  chatName: string | null;
  personName: string | null;
  contactName: string | null;
}): string {
  const isGroup = a.chatJid.endsWith("@g.us");
  if (isGroup) return a.chatName?.trim() || shortJid(a.chatJid);
  return (
    a.personName?.trim() ||
    a.contactName?.trim() ||
    a.chatName?.trim() ||
    shortJid(a.chatJid)
  );
}

/** One chat-list row (the latest message per chat, with the resolved display name). */
export interface WhatsappChatItem {
  chat_jid: string;
  name: string;
  preview: string | null;
  ts: string | null;
  is_from_me: number;
  person_id: number | null;
  id: string;
  media_type: string | null;
  media_desc: string | null;
  transcript: string | null;
  status: string | null;
  hidden: boolean;
  ai_disabled: boolean;
  favorite: boolean;
}

export interface LatestPerChatOpts {
  /** Max chats returned (newest-active first). */
  limit?: number | undefined;
  /** Contacts DB override (tests inject a fixture; runtime derives whatsapp_contacts_db_path). */
  contacts?: Database | undefined;
  /** Include chats marked hidden (169). Default false — hidden chats are excluded from the feed. */
  includeHidden?: boolean | undefined;
}

/**
 * The most-recent ingested message PER `chat_jid` (one row per chat), newest chat first, bounded by
 * `limit`. Each row carries the resolved chat name (see resolveChatName) + preview + ts + is_from_me.
 * Names come from the `person` registry (partner jid → real_name) and the bridge's whatsmeow contacts.
 */
export async function latestPerChat(
  store: Store,
  opts: LatestPerChatOpts = {},
): Promise<WhatsappChatItem[]> {
  const limit = opts.limit ?? 50;







  const latest = store.q
    .select({
      chat_jid: store.t.whatsappMessage.chat_jid,
      mts: max(store.t.whatsappMessage.ts).as("mts"),
    })
    .from(store.t.whatsappMessage)
    .groupBy(store.t.whatsappMessage.chat_jid)
    .as("latest");

  const rows = (await store.q
    .select(HIT_COLUMNS(store.t))
    .from(store.t.whatsappMessage)
    .innerJoin(
      latest,
      and(
        eq(store.t.whatsappMessage.chat_jid, latest.chat_jid),
        eq(store.t.whatsappMessage.ts, latest.mts),
      ),
    )
    .orderBy(desc(store.t.whatsappMessage.ts), desc(store.t.whatsappMessage.id))) as WhatsappHit[];



  const injectedContacts = opts.contacts;
  const handle = injectedContacts ?? (await openContactsDb(store));
  const contactNames = handle
    ? await loadContactNames(store, { contacts: handle })
    : new Map<string, string>();
  const lidMap = handle ? await loadLidMap(store, { contacts: handle }) : new Map<string, string>();
  if (handle && !injectedContacts) handle.close();


  const personByJid = new Map(
    (await listPersonsFor(store))
      .filter((p) => p.whatsapp_jid)
      .map((p) => [p.whatsapp_jid as string, p]),
  );




  const byCanonical = new Map<string, WhatsappHit>();
  for (const r of rows) {
    if (!isConversationJid(r.chat_jid)) continue;
    const canon = canonicalJid(r.chat_jid, lidMap);
    const prev = byCanonical.get(canon);
    if (!prev || (r.ts ?? "") > (prev.ts ?? "")) {
      byCanonical.set(canon, { ...r, chat_jid: canon });
    }
  }







  const prefRows = (await store.q
    .select({
      chat_jid: store.t.whatsappChatPref.chat_jid,
      hidden: store.t.whatsappChatPref.hidden,
      ai_disabled: store.t.whatsappChatPref.ai_disabled,
      favorite: store.t.whatsappChatPref.favorite,
    })
    .from(store.t.whatsappChatPref)) as Array<{
    chat_jid: string;
    hidden: number | boolean | null;
    ai_disabled: number | boolean | null;
    favorite: number | boolean | null;
  }>;
  const prefByJid = new Map(
    prefRows.map((p) => [
      p.chat_jid,
      {
        chat_jid: p.chat_jid,
        hidden: readBool(p.hidden),
        ai_disabled: readBool(p.ai_disabled),
        favorite: readBool(p.favorite),
      },
    ]),
  );

  const sorted = [...byCanonical.values()].sort((a, b) => (b.ts ?? "").localeCompare(a.ts ?? ""));
  const visible = opts.includeHidden
    ? sorted
    : sorted.filter((r) => !prefByJid.get(r.chat_jid)?.hidden);
  const merged = visible.slice(0, limit);

  const out: WhatsappChatItem[] = [];
  for (const r of merged) {
    const isGroup = r.chat_jid.endsWith("@g.us");
    const partner = isGroup ? null : (personByJid.get(r.chat_jid) ?? null);
    const name = resolveChatName({
      chatJid: r.chat_jid,
      chatName: r.chat_name,
      personName: partner?.real_name ?? null,
      contactName: contactNames.get(r.chat_jid) ?? null,
    });
    const pref = prefByJid.get(r.chat_jid);
    out.push({
      chat_jid: r.chat_jid,
      name,
      preview: messagePreview(r.content),
      ts: r.ts,
      is_from_me: readBool(r.is_from_me) ? 1 : 0,
      person_id: partner?.id ?? null,
      id: r.id,
      media_type: r.media_type ?? null,
      media_desc: r.media_desc ?? null,
      transcript: r.transcript ?? null,
      status: r.status ?? null,
      hidden: pref?.hidden ?? false,
      ai_disabled: pref?.ai_disabled ?? false,
      favorite: pref?.favorite ?? false,
    });
  }
  return out;
}
