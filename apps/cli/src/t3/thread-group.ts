import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { teamFolders } from "../dev-folders.ts";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { Project } from "../project.ts";
import type { Team, TeamView } from "../team.ts";
import type { T3Thread, T3ThreadGroup, T3ThreadSummary } from "./client.ts";
import { credentialPath, openSummary, openThreads, writableThread, isT3ThreadStatus, isT3Timeout, t3BaseUrl } from "./client.ts";
import { clientRequestIdFor, readThreadHeader, t3Seam, type T3Seam } from "./dispatch.ts";
import { warn } from "../output.ts";
import { roleHost, runPlace, type RoleRun } from "../role-run.ts";
import { teamAllowsMachine } from "../team.ts";
import type { RoleBackend } from "../commands/role.ts";
import { resolveRepoWith, type SpinoffRow } from "../../../../platform/cli-coord/src/commands/spinoff.ts";

// UUIDv5 in the URL namespace. The slug alone identifies the team across stores and machines.
export function teamGroup(team: Pick<Team, "name" | "display_name" | "icon">): T3ThreadGroup {
  const hash = createHash("sha1")
    .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex"))
    .update("https://github.com/slashsuite/omnislash/teams/" + team.name)
    .digest();
  hash[6] = (hash[6]! & 15) | 80;
  hash[8] = (hash[8]! & 63) | 128;
  const h = hash.toString("hex");
  const emoji = team.icon?.trim();
  return {
    id: [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join("-"),
    name: team.display_name?.trim() || team.name,
    ...(emoji ? { icon: { kind: "emoji", emoji } } : {}),
  };
}

type Member = Pick<Project, "id" | "name" | "team_name">;

function checkoutPath(path: string) {
  if (!path) return null;
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Collect all matches first. Giving an exact slug priority can hide a conflicting checkout alias. */
export function buildMembership(repo: string, itemProject: string | null, projects: Member[], checkouts: Record<string, string>, home = homedir()) {
  const direct = isAbsolute(repo) ? basename(repo) : repo;
  const aliases = new Set<string>();
  // A directory name is only a candidate when it actually names a project.
  if (!isAbsolute(repo) || projects.some(p => p.id === direct || p.name === direct)) aliases.add(direct);
  const configured = checkouts[direct];
  const folders = teamFolders(home);
  const effective = (slug: string) => {
    try {
      return checkoutPath(resolveRepoWith(checkouts, slug, home, folders));
    } catch {
      return null;
    }
  };
  const resolved = effective(direct);
  const path = isAbsolute(repo) ? checkoutPath(repo) : resolved ?? (configured ? checkoutPath(configured) : null);
  let mismatch = (aliases.has(direct) && !!resolved && resolved !== path) ||
    (configured !== undefined && (!path || checkoutPath(configured) !== path));
  if (path) {
    for (const [slug, dir] of Object.entries(checkouts)) {
      if (checkoutPath(dir) !== path) continue;
      aliases.add(slug);
      const target = effective(slug);
      if (target !== path) mismatch = true;
    }
    for (const { id } of projects) {
      if (id !== direct && effective(id) === path) aliases.add(id);
    }
  }
  const repos = projects.filter(p => aliases.has(p.id) || aliases.has(p.name));
  const items = projects.filter(p => p.id === itemProject || p.name === itemProject);
  const matches = [...repos, ...items];
  const teams = new Set(matches.map(p => p.team_name));
  // A legacy absolute path must resolve back from its project on this machine.
  if (isAbsolute(repo) && (!repos[0] || effective(repos[0].id) !== path)) mismatch = true;
  const reason = repos.length > 1 || items.length > 1 ? "ambiguous membership"
    : mismatch || aliases.size !== 1 || !repos[0] || !aliases.has(repos[0].id) || !items.length || items[0]?.id !== itemProject || matches.some(p => !p.team_name) ? "unknown membership"
    : teams.size !== 1 ? "conflicting membership" : null;
  return { teams, aliases, members: matches.map(p => p.id), team: reason ? null : repos[0]!.team_name, reason };
}

interface Binding {
  threadId: string;
  here: boolean;
  active: boolean;
  proof: string | null;
  membership?: ReturnType<typeof buildMembership>;
}

/** The same decision gates a write and a preview. Proof always names a thread, never just a row. */
function ownershipSkip(team: TeamView, binding: Binding): string | null {
  const { threadId, membership } = binding;
  if (!binding.here) return "other host";
  if (!binding.active || !threadId) return "inactive";
  if (membership?.reason) return membership.reason;
  if (membership && (membership.team !== team.name || !membership.members.every(id => team.members.includes(id)))) return "unknown membership";
  return null;
}

export function skipReason(team: TeamView, binding: Binding): string | null {
  return ownershipSkip(team, binding) ?? (binding.proof !== binding.threadId ? "unverified" : null);
}

const nonempty = (value: unknown) => typeof value === "string" && !!value.trim();
const nullableString = (value: unknown) => value === null || typeof value === "string";

function validGroup(group: T3ThreadGroup) {
  if (!nonempty(group.id) || !nonempty(group.name)) return false;
  const icon = group.icon;
  if (icon === undefined || icon === null) return true;
  if (icon.kind === "emoji") return nonempty(icon.emoji);
  if (icon.kind === "lucide") return nonempty(icon.name) && nonempty(icon.color);
  return icon.kind === "monogram" && nonempty(icon.text) && nonempty(icon.color);
}

function validContext(row: T3Thread | T3ThreadSummary) {
  return nonempty(row.threadId) && typeof row.title === "string" && isT3ThreadStatus(row.status) &&
    nonempty(row.model) && nonempty(row.providerInstanceId) &&
    (!("projectId" in row) || nonempty(row.projectId)) &&
    (!("settled" in row) || typeof row.settled === "boolean") &&
    (!("latestRunId" in row) || nullableString(row.latestRunId)) &&
    (!("parentThreadId" in row) || nullableString(row.parentThreadId)) &&
    (!("relationshipToParent" in row) || nullableString(row.relationshipToParent)) &&
    (!("creationSource" in row) || nonempty(row.creationSource)) &&
    (!("snoozed" in row) || typeof row.snoozed === "boolean") &&
    (!("snoozedUntil" in row) || nullableString(row.snoozedUntil)) &&
    (!("createdAt" in row) || nonempty(row.createdAt)) &&
    (!("updatedAt" in row) || nonempty(row.updatedAt)) &&
    (!("group" in row) || row.group === null || (!!row.group && validGroup(row.group)));
}

// The tool schema allows compact list summaries. The final read must be a full header.
function threadSkip(threadId: string, thread: T3Thread, summary: T3ThreadSummary | undefined): string | null {
  if (thread?.threadId !== threadId || !writableThread(thread)) return "unverified";
  if (!summary || (summary.projectId !== undefined && summary.projectId !== thread.projectId)) return "unknown";
  if (!openSummary(thread)) return "inactive";
  if (!validContext(thread) || thread.settled !== false || thread.archived !== false ||
    !nonempty(thread.projectId) || !nullableString(thread.branch) || !nullableString(thread.worktreePath) ||
    !nullableString(thread.latestRunId) || !nullableString(thread.activeRunId)) return "unknown";
  for (const count of [thread.itemCount, thread.runCount, thread.pendingRequestCount]) {
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) return "unknown";
  }
  return thread.group ? "already grouped" : null;
}

/** Only a capable host can distinguish an omitted loose group from missing support. */
async function scanGroups(seam: T3Seam, team: TeamView, signal: AbortSignal) {
  if (!seam.group || !await seam.supportsGrouping?.(signal)) throw new Error("unsupported");
  const proposed = teamGroup(team);
  const listed = new Map<string, T3ThreadSummary>();
  if (!nonempty(team.name) || !validGroup(proposed)) throw new Error("invalid team");
  let existing: T3ThreadGroup | undefined;
  let cursor = 0;
  let total: number | undefined;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    signal.throwIfAborted();
    const page = await seam.list({ ...openThreads, cursor, limit: 100 }, signal);
    if (!Array.isArray(page.threads) || page.threads.length > 100) throw new Error("invalid group list");
    const end = cursor + page.threads.length;
    if (page.total === undefined || !Number.isSafeInteger(page.total) || page.total < end || (total !== undefined && total !== page.total)) throw new Error("invalid total");
    total = page.total;
    for (const row of page.threads) {
      if (!validContext(row) || !openSummary(row) || listed.has(row.threadId)) throw new Error("invalid group row");
      listed.set(row.threadId, row);
      if (row.group?.id === proposed.id) {
        if (existing && !isDeepStrictEqual(existing, row.group)) throw new Error("conflicting group metadata");
        existing = row.group;
      }
    }
    if (page.nextCursor === null && total === end) return { group: existing ?? proposed, listed };
    if (page.nextCursor !== end || end === cursor || end >= total) throw new Error("incomplete group list");
    cursor = end;
  }
  throw new Error("group scan limit");
}

async function bounded<T>(work: (signal: AbortSignal) => Promise<T>, ms = 3000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const timeout = new Error("timeout");
        controller.abort(timeout);
        reject(timeout);
      }, ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function bestEffort(work: (signal: AbortSignal) => Promise<void>) {
  try {
    await bounded(work);
  } catch (err) {
    const why = isT3Timeout(err) || (err instanceof Error && err.message === "timeout") ? "timed out" : "unsupported, refused or unavailable";
    warn("t3: team grouping " + why + ". The thread binding stands.");
  }
}

type GroupScan = Awaited<ReturnType<typeof scanGroups>>;

async function inspectThread(seam: T3Seam, scan: GroupScan, threadId: string, signal: AbortSignal, stillOwned?: () => Promise<boolean>) {
  signal.throwIfAborted();
  const summary = scan.listed.get(threadId);
  if (!summary) return "not listed as open";
  if (!writableThread(summary)) return "unverified";
  if (summary.group) return "already grouped";
  if (stillOwned && !await stillOwned()) return "ownership changed";
  signal.throwIfAborted();
  // T3 has no conditional group action. Keep the final read adjacent to the write.
  const thread = await readThreadHeader(seam, threadId, signal);
  signal.throwIfAborted();
  const reason = threadSkip(threadId, thread, summary);
  if (!reason && stillOwned) {
    if (!seam.group) throw new Error("unsupported");
    await seam.group(threadId, scan.group, signal);
  }
  return reason;
}

async function applyGroup(seam: T3Seam, team: TeamView, binding: Binding, signal: AbortSignal, stillOwned: () => Promise<boolean>) {
  if (skipReason(team, binding)) return;
  const scan = await scanGroups(seam, team, signal);
  const reason = await inspectThread(seam, scan, binding.threadId, signal, stillOwned);
  if (reason === "unknown") throw new Error("missing group metadata");
}

async function lookup(seam: T3Seam, key: string, signal: AbortSignal) {
  if (!key || !seam.launchByRequest) throw new Error("unsupported");
  return seam.launchByRequest(key, signal);
}

// A role's launch key includes a nonce and an explicit adoption has no key. Keep one local
// fingerprint per seat so a later command can distinguish either from a legacy title match.
async function roleProof(run: RoleRun, verified: boolean, signal: AbortSignal) {
  const dir = credentialPath() + ".bindings";
  const key = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const path = join(dir, key([run.machine, run.t3_host, run.team, run.role]));
  const digest = key([run.team, run.role, run.machine, run.t3_host, run.started_at, run.id, run.thread_id]);
  if (verified) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    await writeFile(path, digest, { mode: 0o600 });
    return run.thread_id;
  }
  return (await readFile(path, "utf8").catch(() => null)) === digest ? run.thread_id : null;
}

function roleBinding(team: TeamView, runs: RoleRun[], run: RoleRun, threadId: string, host: string): Binding {
  return {
    threadId, proof: null,
    here: runPlace(run, host, t3BaseUrl()) === "here" && teamAllowsMachine(team.machines, host),
    active: run.team === team.name && run.thread_id === threadId && !run.ended_at &&
      runs.filter(r => r.thread_id === threadId).length === 1 &&
      runs.some(r => r.id === run.id && r.team === run.team && r.started_at === run.started_at && r.thread_id === threadId && r.role === run.role && runPlace(r, host, t3BaseUrl()) === "here" && !r.ended_at) &&
      team.threads.some(t => t.role === run.role && t.thread_id === threadId),
  };
}

export function groupRole(backend: RoleBackend, seam: T3Seam, run: RoleRun, threadId: string, evidence?: { verifiedId: string } | { request: string }) {
  return bestEffort(async signal => {
    const host = roleHost(backend);
    if (runPlace(run, host, t3BaseUrl()) !== "here" || run.thread_id !== threadId || run.ended_at) return;
    const verifiedId = evidence && ("request" in evidence ? await lookup(seam, evidence.request, signal) : evidence.verifiedId);
    signal.throwIfAborted();
    const proof = await roleProof(run, verifiedId === threadId, signal);
    signal.throwIfAborted();
    if (!proof) return;
    const [team, runs] = await Promise.all([backend.team.show(run.team), backend.open(run.team)]);
    if (!team) return;
    const binding = roleBinding(team, runs, run, threadId, host);
    await applyGroup(seam, team, { ...binding, proof }, signal, async () => {
      const [current, open] = await Promise.all([backend.team.show(run.team), backend.open(run.team)]);
      return !!current && isDeepStrictEqual(teamGroup(current), teamGroup(team)) &&
        !ownershipSkip(current, roleBinding(current, open, run, threadId, host)) &&
        await roleProof(run, false, signal) === threadId;
    });
  });
}

export interface BuildReads {
  rows(): Promise<SpinoffRow[]>;
  projects(): Promise<Project[]>;
  checkouts(): Promise<Record<string, string>>;
  itemProject(id: string): Promise<string | null>;
  team(name: string): Promise<TeamView | null>;
  here(row: SpinoffRow): boolean;
}

function activeBuild(row: SpinoffRow) {
  return row.launcher === "t3" && !!row.t3_thread_id && (row.status === "launched" || row.status === "ready-for-gate");
}

function buildBinding(reads: BuildReads, rows: SpinoffRow[], row: SpinoffRow, item: string | null, projects: Project[], checkouts: Record<string, string>) {
  return {
    threadId: row.t3_thread_id ?? "",
    active: activeBuild(row) && rows.filter(r => activeBuild(r) && r.t3_thread_id === row.t3_thread_id).length === 1,
    here: row.t3_host === t3BaseUrl() && reads.here(row),
    membership: buildMembership(row.repo, item, projects, checkouts),
  };
}

async function currentBuild(reads: BuildReads, id: number, threadId: string, signal: AbortSignal) {
  const rows = await reads.rows();
  signal.throwIfAborted();
  const row = rows.find(r => r.id === id && r.t3_thread_id === threadId);
  if (!row || !activeBuild(row) || !row.item_id || row.t3_host !== t3BaseUrl() || !reads.here(row)) return null;
  const [item, projects, checkouts] = await Promise.all([reads.itemProject(row.item_id), reads.projects(), reads.checkouts()]);
  signal.throwIfAborted();
  const binding = buildBinding(reads, rows, row, item, projects, checkouts);
  if (!binding.active || !binding.here || !binding.membership.team) return null;
  const team = await reads.team(binding.membership.team);
  signal.throwIfAborted();
  if (!team) return null;
  return { team, binding };
}

/** Only a direct launch carries proof through the stamp. All other paths need the request lookup. */
export function groupBuild(reads: BuildReads, id: number, threadId: string, launch?: { seam: T3Seam; verifiedId?: string | undefined }) {
  return bestEffort(async signal => {
    const current = () => currentBuild(reads, id, threadId, signal);
    const initial = await current();
    if (!initial) return;
    const { team, binding } = initial;
    const seam = launch?.seam ?? await t3Seam(signal);
    signal.throwIfAborted();
    const proof = launch?.verifiedId ?? await lookup(seam, clientRequestIdFor(id), signal);
    await applyGroup(seam, team, { ...binding, proof }, signal, async () => {
      const latest = await current();
      return !!latest && isDeepStrictEqual(teamGroup(latest.team), teamGroup(team)) && !ownershipSkip(latest.team, { ...latest.binding, proof });
    });
  });
}

interface PreviewRow {
  source: string;
  thread_id: string;
  eligible: boolean;
  placed?: boolean;
  reason: string | null;
}

/** Read the same bindings as a launch. Never start a role, repair a seat or write a fingerprint. */
export async function teamGroups(team: TeamView, open: () => Promise<RoleRun[]>, reads: BuildReads, mode: "preview" | "apply") {
  const apply = mode === "apply";
  const threads: PreviewRow[] = [];
  const unknown: string[] = [];
  let scan: ReturnType<typeof scanGroups> | undefined;
  let connection: Promise<T3Seam> | undefined;
  const local = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const seam = await (connection ??= t3Seam(signal));
    signal.throwIfAborted();
    return seam;
  };
  const add = (source: string, thread_id: string, reason: string | null) => {
    threads.push({ source, thread_id, eligible: !reason, reason, ...(apply ? { placed: !reason } : {}) });
  };
  const inspect = async (source: string, binding: Binding, proof: (signal: AbortSignal) => Promise<string | null>, recheck: (signal: AbortSignal) => Promise<boolean>) => {
    const { threadId } = binding;
    const reason = await bounded(async signal => {
      const preflight = ownershipSkip(team, binding);
      if (preflight) return preflight;
      const seam = await local(signal);
      const result = await (scan ??= bounded(inner => scanGroups(seam, team, inner)));
      signal.throwIfAborted();
      if (!result.listed.has(threadId)) return "not listed as open";
      binding.proof = await proof(signal);
      const skip = skipReason(team, binding);
      if (skip) return skip;
      return inspectThread(seam, result, threadId, signal, apply ? () => recheck(signal) : undefined);
    }).catch(() => apply ? "unknown (placement unconfirmed)" : "unknown");
    add(source, threadId, reason);
  };
  const runs = await bounded(open).catch(() => null);
  if (!runs) unknown.push("roles");
  if (runs) for (const run of runs) {
    if (!run.thread_id || run.ended_at) continue;
    await inspect(run.role, roleBinding(team, runs, run, run.thread_id, roleHost({})), signal => roleProof(run, false, signal), async signal => {
      const [current, latest] = await Promise.all([reads.team(team.name), open()]);
      signal.throwIfAborted();
      return !!current && isDeepStrictEqual(teamGroup(current), teamGroup(team)) &&
        !ownershipSkip(current, roleBinding(current, latest, run, run.thread_id!, roleHost({}))) &&
        await roleProof(run, false, signal) === run.thread_id;
    });
  }
  for (const seat of team.threads) {
    if (!runs?.some(r => r.role === seat.role && r.thread_id === seat.thread_id)) add(seat.role, seat.thread_id, runs ? "unverified" : "unknown");
  }

  const rows = await bounded(() => reads.rows()).catch(() => null);
  if (!rows) unknown.push("builds");
  if (rows?.some(activeBuild)) {
    const projects = await bounded(() => reads.projects()).catch(() => null);
    const checkouts = await bounded(() => reads.checkouts()).catch(() => null);
    if (!projects || !checkouts) unknown.push("membership");
    for (const row of rows.filter(activeBuild)) {
      const item = row.item_id ? await bounded(() => reads.itemProject(row.item_id!)).catch(() => null) : null;
      const binding = buildBinding(reads, rows, row, item, projects ?? [], checkouts ?? {});
      // Visible item or checkout IDs can identify a preview candidate even when the project list is restricted.
      const candidate = team.members.some(id => id === item || id === basename(row.repo) || binding.membership.aliases.has(id));
      if (!candidate && !binding.membership.teams.has(team.name)) continue;
      const source = "build #" + row.id;
      if (!projects || !checkouts) add(source, binding.threadId, "unknown membership");
      else await inspect(source, { ...binding, proof: null }, async signal => lookup(await local(signal), clientRequestIdFor(row.id), signal), async signal => {
        const latest = await currentBuild(reads, row.id, binding.threadId, signal);
        return !!latest && isDeepStrictEqual(teamGroup(latest.team), teamGroup(team)) &&
          !ownershipSkip(latest.team, { ...latest.binding, proof: binding.threadId });
      });
    }
  }
  const result = await scan?.catch(() => null);
  if (!result) unknown.push("group metadata");
  return { group: result?.group ?? teamGroup(team), threads, unknown };
}
