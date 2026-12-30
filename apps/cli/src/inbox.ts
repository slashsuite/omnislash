// A team role's inbox: `ob send <team> <role>` stores a message, `ob inbox <team> <role>` lists the unread ones, and a
// run marks what it read. A builder's handoff writes its readying note here too (kind `handoff`), next to the T3 note.
//
// The store half, served locally and over the API, so a message reaches the role from any machine and a message to a
// replaced thread is still there for the next run. Delivery into a run is not here: this only stores and lists.
import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { architectScopeMatches, recordArchitectWork } from "./architect-activity.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { UnknownTeamError } from "./project.ts";
import { getTeam, teamView, type TeamRole } from "./team.ts";

export const SPIKE_ANSWER_PREFIX = "ob-spike-answer-v1-";
export const ROLE_MESSAGE_KINDS = ["message", "handoff"] as const;
export type RoleMessageKind = (typeof ROLE_MESSAGE_KINDS)[number];

export interface RoleMessage {
  id: number;
  team: string;
  role: TeamRole;
  /** Who sent it: an agent id, or `owner`. Free text. */
  from_actor: string;
  kind: RoleMessageKind;
  /** The ticket a handoff is for; null for a message. */
  ref: string | null;
  body: string;
  /** A handoff's retry key, so a second handoff of one commit stores nothing. */
  client_key: string | null;
  created_at: string;
  read_at: string | null;
  /** The run or agent id that read it. */
  read_by: string | null;
  withdrawn_at: string | null;
}

export interface RoleMessageInput {
  team: string;
  role: TeamRole;
  from: string;
  kind: RoleMessageKind;
  ref?: string | null;
  body: string;
  clientKey?: string | null;
}

/**
 * A role that may receive: the architect, the sentinel (OS-181: every team has one, started on delivery when it has
 * no thread), or a role with a thread bound on the team. Refused by name otherwise.
 */
export async function requireRecipient(s: Store, team: string, role: TeamRole): Promise<void> {
  const t = await getTeam(s, team);
  if (!t) throw new UnknownTeamError(team);
  if (role === "architect" || role === "sentinel") return;
  const view = await teamView(s, t);
  if (!view.threads.some((th) => th.role === role)) {
    throw new AppError(`team '${team}' has no ${role} bound, so nothing was stored (start one with \`ob role start ${team} ${role}\`, see \`ob t3 team show ${team}\`)`);
  }
}

// Only these columns cross the public inbox boundary, including on retries.
function messageFields(t: Store["t"]["roleMessage"]) {
  return {
    id: t.id, team: t.team, role: t.role, from_actor: t.from_actor, kind: t.kind, ref: t.ref,
    body: t.body, client_key: t.client_key, created_at: t.created_at, read_at: t.read_at,
    read_by: t.read_by, withdrawn_at: t.withdrawn_at,
  };
}

async function messageById(s: Store, id: number): Promise<RoleMessage | null> {
  const t = s.t.roleMessage;
  const rows = (await s.q.select(messageFields(t)).from(t).where(eq(t.id, id)).limit(1)) as RoleMessage[];
  return rows[0] ?? null;
}

async function validateMessage(s: Store, input: RoleMessageInput) {
  if (!input.body.trim()) throw new UsageError("the message body is empty");
  if (!input.from.trim()) throw new UsageError("the sender is empty");
  await requireRecipient(s, input.team, input.role);
}

const intents = ["planning", "routine", "work", "direct"] as const;
type Intent = typeof intents[number];
type ArchitectMessageInput = RoleMessageInput & {
  role: "architect";
  clientKey: string;
  intent: Intent;
} & ({ projectId: string; itemId?: string } | { projectId?: undefined; itemId?: undefined });

async function insertMessage(s: Store, input: RoleMessageInput, metadata?: {
  intent?: Intent; projectId?: string; itemId?: string; staleOccurrence?: string;
}) {
  const t = s.t.roleMessage;
  const inserted = (await s.q
    .insert(t)
    .values({
      team: input.team,
      role: input.role,
      from_actor: input.from,
      kind: input.kind,
      ref: input.ref ?? null,
      body: input.body,
      client_key: input.clientKey ?? null,
      created_at: nowIso(),
      architect_intent: metadata?.intent ?? null,
      project_id: metadata?.projectId ?? null,
      item_id: metadata?.itemId ?? null,
      stale_occurrence: metadata?.staleOccurrence ?? null,
    })
    .onConflictDoNothing()
    .returning(messageFields(t))) as RoleMessage[];
  return inserted[0];
}

/**
 * Store one message for a team role. A message with a `clientKey` already stored is answered as it is and nothing is
 * written (`created` false), which is how a repeated handoff of one commit stays one row.
 */
export async function sendRoleMessage(db: Database | Store, input: RoleMessageInput): Promise<{ message: RoleMessage; created: boolean }> {
  const s = asStore(db);
  await validateMessage(s, input);
  const inserted = await insertMessage(s, input);
  if (inserted) return { message: inserted, created: true };
  const t = s.t.roleMessage;
  const rows = (await s.q.select(messageFields(t)).from(t).where(eq(t.client_key, input.clientKey ?? "")).limit(1)) as RoleMessage[];
  if (!rows[0]) throw new AppError(`could not store the message for ${input.team} ${input.role}, and no earlier one was found; re-run`);
  if (input.clientKey?.startsWith(SPIKE_ANSWER_PREFIX) && (rows[0].team !== input.team || rows[0].role !== input.role)) {
    throw new AppError("this spike answer is already stored for a different recipient");
  }
  return { message: rows[0], created: false };
}

function isIntent(value: unknown): value is Intent {
  return intents.some(intent => intent === value);
}

function messageScope(input: ArchitectMessageInput) {
  if (input.role !== "architect" || !isIntent(input.intent)) throw new UsageError("Invalid architect message");
  if (typeof input.clientKey !== "string" || !input.clientKey.trim()) throw new UsageError("Missing message key");
  if (input.projectId === undefined) {
    if (input.itemId !== undefined) throw new UsageError("Item requires a project");
    return undefined;
  }
  return input.itemId === undefined ? { projectId: input.projectId } : { projectId: input.projectId, itemId: input.itemId };
}

function internalFields(t: Store["t"]["roleMessage"]) {
  return { ...messageFields(t), intent: t.architect_intent, projectId: t.project_id, itemId: t.item_id };
}

/** Store unread mail without reporting new work, even for a direct request. */
export async function deferArchitectMessage(store: Store, input: ArchitectMessageInput) {
  const scope = messageScope(input);
  return store.txn("defer architect message", async tx => {
    await validateMessage(tx, input);
    if (scope && !await architectScopeMatches(tx, input.team, scope, "write")) throw new UsageError("Invalid message scope");
    const inserted = await insertMessage(tx, input, { intent: input.intent, ...scope });
    if (inserted) return { message: inserted, created: true };

    const t = tx.t.roleMessage;
    const [prior] = await tx.q.select(internalFields(t)).from(t).where(eq(t.client_key, input.clientKey));
    if (!prior || prior.team !== input.team || prior.role !== input.role || prior.from_actor !== input.from ||
      prior.kind !== input.kind || prior.ref !== (input.ref ?? null) || prior.body !== input.body ||
      prior.intent !== input.intent || prior.projectId !== (input.projectId ?? null) || prior.itemId !== (input.itemId ?? null)) {
      throw new AppError("Message key conflict");
    }
    const { intent, projectId, itemId, ...message } = prior;
    return { message: message as RoleMessage, created: false };
  });
}

export class MessageKeyConflict extends AppError {}

/** Only the locked tick observation can bind a new alert. Never update a competing sender's row. */
export async function insertStaleAlert(tx: Store, input: RoleMessageInput, occurrence: string | null) {
  await validateMessage(tx, input);
  const created = await insertMessage(tx, input, occurrence ? { staleOccurrence: occurrence } : undefined);
  if (!created) throw new MessageKeyConflict("Message key conflict");
  return created.id;
}

/** The caller has already checked eligibility. Only the event identity can deduplicate work. */
export async function recordArchitectMessage(store: Store, source: string, transition: string,
  input: ArchitectMessageInput & { intent: "work" | "direct" }, inserted?: (id: number) => void) {
  const scope = messageScope(input);
  if (input.intent !== "work" && input.intent !== "direct") throw new UsageError("Invalid work intent");
  await validateMessage(store, input);
  return recordArchitectWork(store, input.team, source, transition, async tx => {
    const message = await insertMessage(tx, input, { intent: input.intent, ...scope });
    if (!message) throw new MessageKeyConflict("Message key conflict");
    inserted?.(message.id);
  }, scope);
}

/** Scope describes the original request. It never grants permission to deliver it. */
export async function readArchitectMessage(store: Store, team: string, id: number) {
  const t = store.t.roleMessage;
  const [row] = await store.q.select(internalFields(t)).from(t)
    .where(and(eq(t.team, team), eq(t.role, "architect"), eq(t.id, id)));
  if (!row) return null;
  const { intent, projectId, itemId, ...message } = row;
  let scopeState: "legacy" | "team" | "valid" | "stale" = "stale";
  if (projectId === null && itemId === null) {
    if (intent === null) scopeState = "legacy";
    else if (isIntent(intent)) scopeState = "team";
  } else if (isIntent(intent) && projectId !== null &&
    await architectScopeMatches(store, team, itemId === null ? { projectId } : { projectId, itemId }, "read")) {
    scopeState = "valid";
  }
  return { ...message as RoleMessage, intent: isIntent(intent) ? intent : null, projectId, itemId, scopeState };
}

/** A role's messages, oldest first: the unread ones that are not withdrawn, or every one with `all`. */
export async function listRoleMessages(db: Database | Store, team: string, role: TeamRole, opts: { all?: boolean } = {}): Promise<RoleMessage[]> {
  const s = asStore(db);
  if (!(await getTeam(s, team))) throw new UnknownTeamError(team);
  const t = s.t.roleMessage;
  const where = and(eq(t.team, team), eq(t.role, role), ...(opts.all ? [] : [isNull(t.read_at), isNull(t.withdrawn_at)]));
  return (await s.q.select(messageFields(t)).from(t).where(where).orderBy(asc(t.id))) as RoleMessage[];
}

/**
 * Mark a role's messages read by a run or agent. An id that is not this role's refuses by name and marks nothing; a
 * message already read keeps its first reader.
 */
export async function markRoleMessagesRead(db: Database | Store, team: string, role: TeamRole, ids: number[], by: string): Promise<RoleMessage[]> {
  const s = asStore(db);
  if (ids.length === 0) throw new UsageError("--read needs at least one message id");
  if (!by.trim()) throw new UsageError("--by names the run or agent that read it");
  if (!(await getTeam(s, team))) throw new UnknownTeamError(team);
  const t = s.t.roleMessage;
  const found = await s.q.select({ id: t.id }).from(t).where(and(eq(t.team, team), eq(t.role, role), inArray(t.id, ids)));
  const missing = ids.filter((id) => !found.some((m) => m.id === id));
  if (missing.length > 0) throw new AppError(`no message ${missing.join(", ")} in the ${team} ${role} inbox, so nothing was marked`);
  await s.q.update(t).set({ read_at: nowIso(), read_by: by }).where(and(inArray(t.id, ids), isNull(t.read_at)));
  const out: RoleMessage[] = [];
  for (const id of ids) out.push((await messageById(s, id))!);
  return out;
}

/** Hide the unread handoffs for these tickets (their ticket closed). Returns how many were withdrawn. */
export async function withdrawHandoffs(db: Database | Store, refs: string[]): Promise<number> {
  const wanted = [...new Set(refs.filter(Boolean))];
  if (wanted.length === 0) return 0;
  const s = asStore(db);
  const t = s.t.roleMessage;
  const rows = await s.q
    .update(t)
    .set({ withdrawn_at: nowIso() })
    .where(and(eq(t.kind, "handoff"), inArray(t.ref, wanted), isNull(t.read_at), isNull(t.withdrawn_at)))
    .returning({ id: t.id });
  return rows.length;
}

/** What a handoff stores in its role's inbox. */
export interface HandoffMessage {
  team: string;
  role: TeamRole;
  from: string;
  ref: string;
  body: string;
  clientKey: string;
}

/**
 * Store a handoff without ever failing it: the T3 note and the row stamp go ahead whatever happens here, and a failure
 * is one stderr line. A server with no inbox route (an older one) answers 404, which lands here too.
 */
export async function storeHandoffQuietly(write: () => Promise<unknown>, warnLine: (text: string) => void): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
    warnLine(`inbox: handoff not stored (${reason})`);
    return false;
  }
}

/** Parse `--read` ids: positive integers, each refused by name otherwise. Pure. */
export function parseMessageIds(raw: string[]): number[] {
  return raw.map((r) => {
    const n = Number(r);
    if (!Number.isInteger(n) || n <= 0) throw new UsageError(`message id '${r}' is not a positive integer`);
    return n;
  });
}
