// `ob role tick` (OS-67): a 15 minute client job that writes what needs a team's architect into its inbox and delivers
// it with `deliverToRole`. When nothing changed it does nothing: no T3 call, no run.
//
// The findings are read from the store only (`tickFindings`), here for the store and on the server for the API client.
// Each finding is one inbox message whose `client_key` carries the finding's stamp, so an unchanged finding writes
// nothing on the next pass and a changed one (a newer heartbeat, an edited item) writes again.
import { isDeepStrictEqual } from "node:util";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { and, eq, isNotNull, isNull, like, or, sql } from "drizzle-orm";
import { automationRestriction, lockArchitectActivity, recordArchitectWork } from "./architect-activity.ts";
import { insertStaleAlert, MessageKeyConflict, recordArchitectMessage } from "./inbox.ts";
import { getConfig } from "./config.ts";
import { DEFAULT_KEY, normalizeRef } from "./refs.ts";
import { parseIssueRef } from "./github-issues.ts";
import { parseGithubIssueUrl, sameRepo } from "./tracker-link.ts";
import { DEFAULTS } from "./settings.ts";
import { openYields } from "../../../platform/cli-coord/src/spinoff-conflicts.ts";
import type { Database } from "bun:sqlite";
import type { Store } from "./db/store.ts";
import { asStore } from "./db/store.ts";
import { isProjectHeld } from "./project-status.ts";
import { getTeam } from "./team.ts";
import { teamRows, waitsOnOwner } from "./team-rows.ts";
import { UnknownTeamError } from "./project.ts";
import { nextWorklist } from "./worklist.ts";
import { PRIORITY_CRITICAL, PRIORITY_FLAKE } from "./priority.ts";
import { itemView } from "./output.ts";
import { dispatchesUnderUsage, NO_USAGE_LINE, type DispatchUsage } from "./usage-gate.ts";
import { getAgent } from "../../../platform/cli-coord/src/agent.ts";
import { parseJsonMap, rowsInTeam } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { itemTicketPathRefs, spinoffRowsServingItem } from "../../../platform/cli-coord/src/spinoff-item.ts";
import { refuseUncheckedDispatch } from "../../../platform/cli-coord/src/spinoff-check.ts";
import { AppError, UsageError } from "./errors.ts";
import { T3_LAUNCHER } from "./t3/dispatch.ts";

/** A builder whose heartbeat (or, with no agent row, whose launch) is older than this is stale. */
const TICK_STALE_MS = 60 * 60 * 1000;

/** Who a tick's messages are from. */
export const TICK_FROM = "tick";

type TickKind = "stale-builder" | "flake" | "idle-repo" | "builder-context";

/** One thing the architect should look at. `stamp` changes exactly when the finding does. */
export interface TickFinding {
  kind: TickKind;
  /** The ticket (stale-builder, flake, builder-context) or the project id (idle-repo). */
  ref: string;
  stamp: string;
  body: string;
}

/** The inbox key a finding is stored once under. Pure. */
export function tickClientKey(team: string, f: Pick<TickFinding, "kind" | "ref" | "stamp">): string {
  return `tick:${team}:${f.kind}:${f.ref}:${f.stamp}`;
}

function olderThan(iso: string | null | undefined, now: Date, ms: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && now.getTime() - t > ms;
}

type Builder = {
  id: number; ticket_ref: string; launched_at: string | null; status: string; launcher?: string | null;
};
type Beat = { id: string; heartbeat_at: string };
type Hint = Pick<TickFinding, "ref" | "stamp">;

function isBuilder(row: Builder) {
  return row.status === "launched" && row.launcher === T3_LAUNCHER;
}

function staleFinding(row: Builder, agent: Beat | null, now: Date): TickFinding | null {
  const at = agent ? agent.heartbeat_at : row.launched_at;
  if (!isBuilder(row) || !at || !olderThan(at, now, TICK_STALE_MS)) return null;
  const mins = Math.floor((now.getTime() - Date.parse(at)) / 60_000);
  const quiet = agent
    ? `its builder ${agent.id} has given no heartbeat for ${mins} minutes (last ${at})`
    : `it launched ${mins} minutes ago (${at}) and no builder has checked in`;
  return {
    kind: "stale-builder",
    ref: row.ticket_ref,
    stamp: `building@${at}`,
    body: `${row.ticket_ref} is building but ${quiet}; check its thread (spinoff row ${row.id}).`,
  };
}

// The store types both dialects as SQLite. BEGIN IMMEDIATE already protects its reads.
async function locked<T>(tx: Store, query: PromiseLike<T>): Promise<T> {
  return tx.kind === "postgres" ? (query as unknown as { for(mode: "share"): Promise<T> }).for("share") : query;
}

function launched(r: Store["t"]["spinoff"], ref: string) {
  return and(eq(r.ticket_ref, ref), eq(r.status, "launched"), eq(r.launcher, T3_LAUNCHER));
}

function builders({ q, t }: Store, ref: string) {
  const r = t.spinoff;
  return q.select({
    id: r.id, ticket_ref: r.ticket_ref, repo: r.repo, item_id: r.item_id, agent_id: r.agent_id,
    launched_at: r.launched_at, status: r.status, launcher: r.launcher, verdict: r.verdict,
  }).from(r).where(launched(r, ref)).orderBy(r.id);
}

function projects({ q, t }: Store) {
  const p = t.project;
  return q.select({ id: p.id, name: p.name, team: p.team_name }).from(p).orderBy(p.id);
}

function recordedCheckout(repo: string, path: string | undefined) {
  if (!path || !isAbsolute(repo) || !isAbsolute(path)) return false;
  try {
    return statSync(repo).isDirectory() && realpathSync(repo) === realpathSync(path);
  } catch {
    return false;
  }
}

// Directory resolution belongs outside the transaction. Keep all inputs to the match so a
// move, rename, new competing project or changed checkout invalidates this evidence.
async function captureBuilder(store: Store, team: string, hint: Hint) {
  if (!await getTeam(store, team)) throw new UnknownTeamError(team);
  const rows = await builders(store, hint.ref);
  const candidates = [];
  for (const row of rows) {
    const agent = row.agent_id ? await getAgent(store, row.agent_id) : null;
    if (staleFinding(row, agent, new Date())?.stamp === hint.stamp) candidates.push({ row, agent });
  }
  if (candidates.length !== 1) return null;
  const { row, agent } = candidates[0]!;
  const mapping = await getConfig(store, "repo_checkouts");
  const checkouts = parseJsonMap(mapping ?? "{}");
  const all = await projects(store);
  const matches = all.filter(p => rowsInTeam([row], [p], checkouts).length);
  const project = matches[0];
  if (matches.length !== 1 || !project || project.team !== team) return null;
  const trusted = row.repo === project.id || recordedCheckout(row.repo, checkouts[project.id]);
  return { row, rows, agent, project, all, mapping, trusted };
}

// Abort even the initial activity insert when the last observation no longer matches.
class ObservationChanged extends Error {}

// Read the same identity evidence to choose the item to lock and again at the
// observation boundary. A lock on the old item cannot protect an absent link,
// another item's ticket path or a newly assigned alias.
function refEvidence({ q, t, unionAll }: Store, ref: string) {
  const { item: i, itemRef: r, linearRef: l, config: c } = t;
  if (parseIssueRef(ref) !== null) {
    return unionAll(
      q.select({
        source: sql<string>`'issue'`.as("source"), owner: sql<string>`${l.item_id}`.as("owner"),
        detail: sql<string | null>`${l.url}`.as("detail"),
      }).from(l).where(isNotNull(l.url)),
      q.select({ source: sql<string>`'tracker'`, owner: c.key, detail: c.value }).from(c).where(eq(c.key, "wayfinder_repo")),
    );
  }
  const raw = ref.trim();
  const key = /^\d+$/.test(raw) ? `${DEFAULT_KEY}-${Number(raw)}` : normalizeRef(raw);
  return unionAll(
    q.select({
      source: sql<string>`'path'`.as("source"), owner: sql<string>`${i.id}`.as("owner"),
      detail: sql<string | null>`${i.body}`.as("detail"),
    }).from(i).where(like(sql`lower(${i.body})`, `%wayfinder/tickets/${raw}-%`.toLowerCase())),
    q.select({ source: sql<string>`'alias'`, owner: r.item_id, detail: sql<null>`null` }).from(r).where(key ? eq(r.ref, key) : sql`false`),
    q.select({ source: sql<string>`'literal'`, owner: i.id, detail: sql<null>`null` }).from(i).where(eq(i.id, raw)),
  );
}

// Follow dispatch precedence without falling back to the stored item ID.
function originalItem(ref: string, rows: { source: string; owner: string; detail: string | null }[]) {
  const issue = parseIssueRef(ref);
  const raw = ref.trim();
  const repo = rows.find(r => r.source === "tracker")?.detail ?? DEFAULTS.wayfinder_repo ?? "";
  const claims = rows.filter(r => {
    if (r.source === "path") return itemTicketPathRefs({ id: r.owner, body: r.detail }).includes(raw);
    if (r.source !== "issue") return false;
    const link = parseGithubIssueUrl(r.detail);
    return link && link.number === issue && sameRepo(link.repo, repo);
  });
  if (claims.length > 1) throw new ObservationChanged();
  if (claims.length || issue !== null) return claims[0]?.owner;
  const literal = rows.find(r => r.source === "literal")?.owner;
  const alias = rows.find(r => r.source === "alias")?.owner;
  if (!/^\d+$/.test(raw)) return alias ?? literal;
  if (literal && alias && alias !== literal) throw new ObservationChanged();
  return literal;
}

async function tickMessage({ q, t }: Store, team: string, ref: string, key: string) {
  // Older scoped clients had their sender rewritten to the token user. The text
  // includes elapsed minutes, so neither field identifies an observation.
  const [m] = await q.select().from(t.roleMessage).where(eq(t.roleMessage.client_key, key));
  if (m && (m.team !== team || m.role !== "architect" || m.kind !== "message" || m.ref !== ref)) {
    throw new AppError("Message key conflict");
  }
  return m;
}

type Captured = NonNullable<Awaited<ReturnType<typeof captureBuilder>>>;

/** Existing rows are locked. Observe missing rows and competing project names in the
 * same statement as the heartbeat and pause history. Later commits order after this alert. */
async function observeBuilder(tx: Store, team: string, captured: Captured, resolved: string | undefined) {
  const { q, t, unionAll } = tx;
  const { id, ticket_ref: ref } = captured.row;
  const { agent: a, roleMessage: m, project: p, config: c } = t;
  const identity = refEvidence(tx, ref).as("identity");
  // Append facts instead of multiplying every project by every notice and link.
  const facts = unionAll(
    q.select({
      source: sql<string>`'project'`.as("source"), owner: sql<string>`${p.id}`.as("owner"),
      detail: sql<string | null>`${p.name}`.as("detail"), team: p.team_name, noticeId: sql<number | null>`null`.as("notice_id"),
    }).from(p),
    q.select({
      source: sql<string>`'notice'`, owner: m.team, detail: m.client_key, team: sql<null>`null`, noticeId: m.id,
    }).from(m).where(and(eq(m.team, team), eq(m.role, "sentinel"), or(like(m.client_key, "conflict:%"), like(m.client_key, "resume:%")))),
    q.select({
      source: identity.source, owner: identity.owner, detail: identity.detail, team: sql<null>`null`, noticeId: sql<null>`null`,
    }).from(identity),
  ).as("facts");
  const evidence = await q.select({
    row: t.spinoff.id, launch: t.spinoff.launched_at, agent: { id: a.id, heartbeat_at: a.heartbeat_at },
    source: facts.source, owner: facts.owner, detail: facts.detail, team: facts.team, notice: facts.noticeId,
  }).from(t.spinoff)
    .leftJoin(a, eq(a.id, t.spinoff.agent_id))
    .leftJoin(c, eq(c.key, "repo_checkouts"))
    .innerJoin(facts, sql`true`)
    .where(and(launched(t.spinoff, ref), captured.mapping === null ? isNull(c.key) : eq(c.value, captured.mapping)))
    .orderBy(sql`${facts.owner}`);
  const current = evidence.filter(e => e.row === id);
  const match = current[0];
  const all = current.flatMap(e => e.source === "project" ? [{ id: e.owner, name: e.detail, team: e.team }] : []);
  const notices = current.flatMap(e => e.notice !== null ? [{ id: e.notice, client_key: e.detail }] : []);
  if (originalItem(ref, current) !== resolved) throw new ObservationChanged();
  const stamp = captured.agent?.heartbeat_at ?? captured.row.launched_at;
  if (!match || !isDeepStrictEqual(all, captured.all) || openYields(notices).has(id) ||
    evidence.some(e => e.row !== id && (e.agent?.heartbeat_at ?? e.launch) === stamp)) throw new ObservationChanged();
  return match.agent;
}

export async function recordStaleBuilder(db: Database | Store, team: string, hint: Hint): Promise<number | null> {
  // Dispatch can keep a free-form legacy ref. Match it verbatim, including internal spaces.
  const at = hint.stamp.slice("building@".length);
  if (!hint.ref.trim() || /[\p{Cc}\p{Cs}]/u.test(hint.ref) || !/^building@\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(hint.stamp) ||
    !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at.replace(/(:\d\d)Z$/, "$1.000Z")) {
    throw new UsageError("Invalid stale builder ref or stamp");
  }
  const store = asStore(db);
  const captured = await captureBuilder(store, team, hint);
  if (!captured) return null;
  const key = tickClientKey(team, { kind: "stale-builder", ref: captured.row.ticket_ref, stamp: hint.stamp });
  try {
    return await store.txn("record stale builder", async tx => {
      const { q, t } = tx;
      const rows = await locked(tx, builders(tx, hint.ref));
      if (!isDeepStrictEqual(rows, captured.rows)) return null;
      const row = rows.find(r => r.id === captured.row.id)!;
      const [project] = await locked(tx, q.select().from(t.project).where(eq(t.project.id, captured.project.id)));
      const [mapping] = await locked(tx, q.select().from(t.config).where(eq(t.config.key, "repo_checkouts")));
      if (!project || project.team_name !== team || (mapping?.value ?? null) !== captured.mapping) return null;

      const resolved = originalItem(row.ticket_ref, await refEvidence(tx, row.ticket_ref));
      if (row.item_id && resolved && resolved !== row.item_id) return null;
      const itemId = row.item_id ?? resolved;
      const [item] = itemId ? await locked(tx, q.select({ project: t.item.project_id }).from(t.item).where(eq(t.item.id, itemId))) : [];
      if ((row.item_id && !item) || (item && item.project !== project.id)) return null;
      // Read without locking the message. The conditional claim comes after the activity lock.
      const prior = await tickMessage(tx, team, row.ticket_ref, key);
      if (prior && (!prior.stale_occurrence || prior.from_actor !== TICK_FROM || prior.read_at !== null ||
        prior.withdrawn_at !== null || prior.architect_intent !== null || prior.project_id !== null || prior.item_id !== null)) return null;

      const scope = captured.trusted && row.item_id && resolved && !waitsOnOwner(row) && !isProjectHeld(project)
        ? { projectId: project.id, itemId: row.item_id } : null;
      if (prior && !scope) return null;
      if (scope) await lockArchitectActivity(tx, team);
      if (row.agent_id) await locked(tx, q.select({ id: t.agent.id }).from(t.agent).where(eq(t.agent.id, row.agent_id)));
      const agent = await observeBuilder(tx, team, captured, resolved);
      const now = new Date();
      const finding = staleFinding(row, agent, now);
      if (!finding || finding.stamp !== hint.stamp || agent?.id !== captured.agent?.id) throw new ObservationChanged();

      const input = { team, role: "architect", from: TICK_FROM, kind: "message", ref: finding.ref, body: finding.body, clientKey: key } as const;
      if (!scope) return insertStaleAlert(tx, input, null);

      // Compare the canonical encoding directly. Even a first heartbeat equal to
      // the launch stamp changes the occurrence, as does a different assigned agent.
      const occurrence = JSON.stringify([1, team, scope.projectId, scope.itemId, row.id, row.agent_id,
        agent?.id ?? null, row.launched_at, agent?.heartbeat_at ?? null, finding.ref]);
      if (prior && prior.stale_occurrence !== occurrence) return null;
      if (await automationRestriction(tx, team, "architect", scope, now)) {
        return prior ? null : insertStaleAlert(tx, input, occurrence);
      }
      const transition = `${row.id}@${agent?.heartbeat_at ?? row.launched_at}`;
      if (prior) {
        await recordArchitectWork(tx, team, "stale-builder", transition, async claim => {
          const m = claim.t.roleMessage;
          const updated = await claim.q.update(m).set({
            architect_intent: "work", project_id: scope.projectId, item_id: scope.itemId, stale_occurrence: null,
          }).where(and(
            eq(m.id, prior.id), eq(m.stale_occurrence, occurrence), eq(m.client_key, key),
            eq(m.team, team), eq(m.role, input.role), eq(m.kind, input.kind), eq(m.from_actor, input.from), eq(m.ref, input.ref),
            eq(m.created_at, prior.created_at), eq(m.body, prior.body),
            isNull(m.architect_intent), isNull(m.project_id), isNull(m.item_id), isNull(m.read_at), isNull(m.withdrawn_at),
          )).returning({ id: m.id });
          // Roll back the event and revision before reporting a lost claim as a no-op.
          if (!updated.length) throw new ObservationChanged();
        }, scope);
        return null;
      }
      const created = await recordArchitectMessage(tx, "stale-builder", transition, { ...input, ...scope, intent: "work" });
      if (!created) return null;
      const message = await tickMessage(tx, team, row.ticket_ref, key);
      if (!message) throw new AppError("Missing stale builder message");
      return message.id;
    });
  } catch (error) {
    if (error instanceof ObservationChanged) return null;
    // A legacy sender may have won since the key check. Inspect the winner only after
    // rolling back the transaction, including the event and revision.
    if (error instanceof MessageKeyConflict && await tickMessage(store, team, hint.ref, key)) return null;
    throw error;
  }
}

/**
 * What needs the team's architect, from the store only: builders gone quiet, flake tickets nobody is fixing, and
 * member projects with nothing in flight whose top item would dispatch today. A paused or archived member is skipped (OS-134). An unknown team throws.
 *
 * "Would dispatch today" includes the dispatch gate's usage lines: `usage` is read by the caller where T3's usage
 * cache is, and an item those lines refuse is passed over, so a high item behind a medium one is still named.
 */
export async function tickFindings(db: Database | Store, team: string, now: Date = new Date(), usage: DispatchUsage = NO_USAGE_LINE): Promise<TickFinding[]> {
  const s = asStore(db);
  if (!(await getTeam(s, team))) throw new UnknownTeamError(team);
  const { members, checkouts, live, teamLive } = await teamRows(s, team);
  const out: TickFinding[] = [];

  // A `building` row (stored `launched`) whose builder has not beaten for an hour.
  for (const row of teamLive) {
    if (!isBuilder(row)) continue;
    const agent = row.agent_id ? await getAgent(s, row.agent_id) : null;
    const finding = staleFinding(row, agent, now);
    if (finding) out.push(finding);
  }

  for (const project of members) {
    // OS-134: a paused or archived project is not watched: no flake or idle-repo finding for it.
    if (isProjectHeld(project)) continue;
    const { items, focusProject, raises } = await nextWorklist(s, { project: project.id });
    for (const item of items) {
      if (item.priority !== PRIORITY_FLAKE) continue;
      if ((await spinoffRowsServingItem(s, live, item)).rows.length > 0) continue;
      const ref = item.ref ?? item.id;
      out.push({
        kind: "flake",
        ref,
        stamp: item.updated_at,
        body: `${ref} is a flake ticket in ${project.id} and no builder is on it: "${item.title}".`,
      });
    }
    if (rowsInTeam(live, [project], checkouts).length > 0) continue;
    for (const item of items) {
      if (item.status === "blocked") continue;
      if (!dispatchesUnderUsage(usage, { critical: item.priority === PRIORITY_CRITICAL, effectivePriority: itemView(item, focusProject, raises).effective_priority })) continue;
      const ref = item.ref ?? item.id;
      try {
        await refuseUncheckedDispatch(s, ref);
      } catch (err) {
        // A refusal means it would not dispatch; anything else (the store failing) fails the pass, never hides the finding.
        if (err instanceof AppError) continue;
        throw err;
      }
      out.push({
        kind: "idle-repo",
        ref: project.id,
        stamp: `${ref}@${item.updated_at}`,
        body: `${project.id} has nothing in flight, and its top dispatchable item ${ref} would dispatch today: "${item.title}".`,
      });
      break;
    }
  }
  return out;
}

/** A builder row as the context check reads it. */
export interface ContextRow {
  id: number;
  ticket_ref: string;
  status: string;
  branch: string;
  worktree: string;
  launcher?: string | null;
  t3_thread_id?: string | null;
}

/**
 * OS-213: a building T3 builder whose thread has passed `limit` context tokens, as one relaunch prompt for the
 * architect. The stamp is the thread the row records, so the prompt is written once per recorded thread however long it
 * stays over. A thread opened by hand is not on the row, so it is not watched (ob has no command to move a launched row
 * to a new thread), and the prompt says so. A thread whose context cannot be read gives no finding. Pure aside from
 * `readContext`.
 */
export function builderContextFindings(rows: readonly ContextRow[], readContext: (threadId: string) => number | null, limit: number): TickFinding[] {
  const out: TickFinding[] = [];
  for (const row of rows) {
    if (row.status !== "launched" || row.launcher !== T3_LAUNCHER || !row.t3_thread_id) continue;
    const tokens = readContext(row.t3_thread_id);
    if (tokens === null || tokens < limit) continue;
    const ref = row.ticket_ref;
    out.push({
      kind: "builder-context",
      ref,
      stamp: `context@${row.t3_thread_id}`,
      body: [
        `${ref}'s builder thread ${row.t3_thread_id} is at ${Math.round(tokens / 1000)}k context, past ${limit / 1000}k (spinoff row ${row.id}).`,
        `Relaunch it at its next quiet point: ask it for a handoff (\`ob note ${ref} "<where it is and what is next>"\`), settle the thread, then open a fresh thread on its worktree ${row.worktree} (branch ${row.branch}) seeded with that note and its brief (\`ob spinoff brief ${ref}\`).`,
        "ob does not relaunch it for you, and it does not watch a thread opened by hand: this prompt is once per recorded thread.",
      ].join(" "),
    });
  }
  return out;
}
