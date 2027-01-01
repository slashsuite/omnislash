import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireFileLock } from "../file-lock.ts";
import type { T3Seam } from "./dispatch.ts";
import { openSummary, t3BaseUrl, writableThread, type T3Thread, type T3ThreadRead, type T3ThreadSummary } from "./client.ts";

type External = NonNullable<T3Seam["external"]>;
type Header = T3Thread & {
  pinned?: boolean;
  pendingBackgroundTasks?: unknown[];
  pendingQuestionRequestIds?: string[];
  blockedOnThreadWait?: boolean;
  lastErrorClass?: string;
  lastErrorCode?: string;
  usageLimitResetAt?: string;
};
type Observation = { run: string; fingerprint: string; until: number | null };
type Receipt = {
  threadId: string;
  environment: string;
  run: string | null;
  deadline: number;
  fingerprint: string;
  state: "reserved" | "confirmed" | "suppressed" | "expired-visible";
  visibleSince?: number;
};
type Result = {
  action: "snoozed" | "renewed" | "would-snooze" | "kept" | "failed";
  reason: string;
  snoozedUntil?: string;
  rule: null;
};
const minute = 60_000;
const interval = 35 * minute;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const validId = (s: unknown): s is string => typeof s === "string" && !!s.trim();
const empty = (v: unknown) => Array.isArray(v) && v.length === 0;
const kept = (reason: string): Result => ({ action: "kept", reason, rule: null });
class Blocked extends Error {}
class Timeout extends Error {}
function requireSafe(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Blocked(reason);
}

// Bound the entire pass, including a stalled response body or a store refresh that ignores abort.
// The losing promise only reads. It can never resume into a write after the timeout.
async function bounded<T>(read: (signal: AbortSignal) => Promise<T>, ms = 10_000): Promise<T> {
  const deadline = performance.now() + ms;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Timeout("snooze check timed out"));
        controller.abort();
      }, ms);
    });
    const result = await Promise.race([timeout, read(controller.signal)]);
    // Synchronous work can block the timer until after the promise resolves.
    if (performance.now() >= deadline) {
      controller.abort();
      throw new Timeout("snooze check timed out");
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function checkInbox(client: External, threadId: string, signal: AbortSignal) {
  const queue = await client.callTool<{ items: unknown[]; nextCursor: unknown; targetRunId?: string; restartForSkillAttemptId?: string }>(
    "t3_queue", { action: "list", threadId, limit: 100 }, signal);
  requireSafe(empty(queue.items) && queue.nextCursor === null && queue.targetRunId === undefined && queue.restartForSkillAttemptId === undefined, "queued work or incomplete queue");
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const links: { pullRequests: { watching: boolean }[]; nextCursor: string | null } = await client.callTool(
      "list_thread_pull_requests", { threadId, ...(cursor ? { cursor } : {}) }, signal);
    requireSafe(Array.isArray(links.pullRequests) && links.pullRequests.every(pr => pr.watching === false), "watched or unreadable pull request");
    if (links.nextCursor === null) return;
    requireSafe(validId(links.nextCursor) && !seen.has(links.nextCursor), "incomplete pull request list");
    seen.add(links.nextCursor);
    cursor = links.nextCursor;
  }
  throw new Blocked("pull request page limit");
}

async function activity(client: External, head: Header, now: number, signal: AbortSignal, budget: { pages: number }, validate: (page: T3ThreadRead) => void) {
  let after = -1;
  let count = 0;
  const digest = createHash("sha256");
  while (budget.pages > 0) {
    budget.pages--;
    const r = await client.callTool<T3ThreadRead>("t3_thread_read", {
      threadId: head.threadId, view: "activity", afterPosition: after, limit: 100, maxCharsPerItem: 1, runLimit: 1,
    }, signal);
    validate(r);
    requireSafe(r.thread.threadId === head.threadId && r.thread.itemCount === head.itemCount && r.thread.latestRunId === head.latestRunId
      && Array.isArray(r.items) && r.items.length <= 100 && typeof r.hasMore === "boolean", "incomplete activity");
    for (const item of r.items) {
      requireSafe(Number.isSafeInteger(item.position) && item.position > after && validId(item.itemId) && validId(item.type)
        && (item.status === "completed" || item.status === "cancelled" || item.status === "failed" || item.status === "interrupted"), "unresolved activity");
      requireSafe(item.createdBy == null || ["user", "system", "agent"].includes(item.createdBy), "unknown author");
      if (item.type === "user_message") requireSafe(validId(item.createdBy) && item.status === "completed", "unresolved input");
      if (item.createdBy === "user") requireSafe(typeof item.updatedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(item.updatedAt)
        && Date.parse(item.updatedAt) < now - 30 * minute, "recent or undated human input");
      after = item.position;
      count++;
      digest.update(JSON.stringify([after, item.itemId, item.runId, item.type, item.status, item.updatedAt]));
    }
    requireSafe(r.items.length ? r.nextPosition === after : !r.hasMore && r.nextPosition === null, "invalid activity cursor");
    if (!r.hasMore) {
      requireSafe(count === head.itemCount, "incomplete activity count");
      return digest.digest("hex");
    }
  }
  throw new Blocked("activity page limit");
}

type Inspect = (head: Header, ancestor: boolean) => string | null;
async function observe(client: External, id: string, clock: () => number, inspect: Inspect, signal: AbortSignal, sawHeader?: (h: Header, run: string | null) => void): Promise<Observation> {
  const now = clock();
  const seen = new Set<string>();
  const digest = createHash("sha256");
  const budget = { pages: 20 };
  let current: string | null = id;
  let run = "";
  let until: number | null = null;
  while (current !== null) {
    requireSafe(!seen.has(current) && budget.pages > 0, "uncertain ancestry");
    seen.add(current);
    const read: T3ThreadRead = await client.callTool("t3_thread_read", {
      threadId: current, view: "activity", limit: 1, maxCharsPerItem: 1, runLimit: 1,
    }, signal);
    const h: Header = read.thread;
    const validate = (h: Header, recentRuns: T3ThreadRead["recentRuns"]) => {
      requireSafe(h.threadId === current, "unknown thread");
      const matchesRun = validId(h.latestRunId) && Array.isArray(recentRuns) && recentRuns.length === 1
        && recentRuns[0]?.runId === h.latestRunId;
      if (current === id) sawHeader?.(h, matchesRun ? h.latestRunId : null);
      requireSafe(validId(h.title) && (h.parentThreadId === null || validId(h.parentThreadId)), "unknown title or parent");
      const identity = inspect(h, current !== id);
      requireSafe(identity, "protected thread, ancestor or conflicting ownership");
      requireSafe(h.status === "completed" && h.activeRunId === null && h.archived === false
        && ((h.settled === false && openSummary(h)) || (current !== id && h.settled === true && (!("archivedAt" in h) || h.archivedAt === null)))
        && (h.pinned == null || h.pinned === false) && writableThread(h)
        && h.lastErrorClass == null && h.lastErrorCode == null && h.usageLimitResetAt == null
        && matchesRun && recentRuns[0]?.status === "completed", "not a verified completed run");
      requireSafe(h.pendingRequestCount === 0 && (h.pendingBackgroundTasks == null || empty(h.pendingBackgroundTasks))
        && (h.pendingQuestionRequestIds == null || empty(h.pendingQuestionRequestIds))
        && (h.blockedOnThreadWait == null || h.blockedOnThreadWait === false), "pending work or wait");
      requireSafe(Number.isSafeInteger(h.itemCount) && h.itemCount! >= 0 && h.itemCount! <= 2000, "unknown or oversized activity");
      requireSafe((h.snoozed === false && h.snoozedUntil === null)
        || (current === id && h.snoozed === true && validId(h.snoozedUntil) && Date.parse(h.snoozedUntil) > now), "uncertain snooze");
      return identity;
    };
    const identity = validate(h, read.recentRuns);
    if (current === id) {
      run = h.latestRunId!;
      until = h.snoozedUntil ? Date.parse(h.snoozedUntil) : null;
    }
    requireSafe(h.itemCount! <= budget.pages * 100, "activity page limit");
    const items = await activity(client, h, now, signal, budget, page => {
      const other = page.thread;
      requireSafe(validate(other, page.recentRuns) === identity && other.parentThreadId === h.parentThreadId, "changed activity header");
      if (current === id) {
        const observed = other.snoozedUntil ? Date.parse(other.snoozedUntil) : null;
        if (until !== null && observed === null && clock() >= until) until = null;
        else requireSafe(observed === until, "changed snooze");
      }
    });
    await checkInbox(client, current, signal);
    digest.update(JSON.stringify([current, identity, h.latestRunId, h.itemCount, items]));
    current = h.parentThreadId ?? null;
  }
  return { run, until, fingerprint: digest.digest("hex") };
}

function load(path: string, environment: string, id?: string): Receipt[] {
  const file = lstatSync(path);
  requireSafe(file.isFile() && !(file.mode & 0o077), "unsafe receipt");
  const { history, checksum } = JSON.parse(readFileSync(path, "utf8")) as { history: Receipt[]; checksum: string };
  requireSafe(Array.isArray(history) && history.length && checksum === hash(JSON.stringify(history)), "damaged receipt");
  const threadId = id ?? history[0]!.threadId;
  const runs = new Set<string | null>();
  for (const r of history) {
    requireSafe(r.environment === environment && validId(threadId) && r.threadId === threadId && !runs.has(r.run)
      && (validId(r.run) || (r.run === null && r.state === "suppressed"))
      && Number.isSafeInteger(r.deadline) && /^[a-f0-9]{64}$/.test(r.fingerprint)
      && ["reserved", "confirmed", "expired-visible", "suppressed"].includes(r.state)
      && (r.state !== "expired-visible" || Number.isSafeInteger(r.visibleSince)), "conflicting receipt");
    runs.add(r.run);
  }
  return history;
}

function sync(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(dir: string, path: string, history: Receipt[]) {
  // A surviving marked lock with no receipt is evidence of loss, never a new thread.
  const lock = path + ".lock";
  if (!lstatSync(lock).size) {
    writeFileSync(lock, "tracked", { mode: 0o600 });
    sync(lock);
  }
  const temp = path + "." + randomUUID();
  writeFileSync(temp, JSON.stringify({ history, checksum: hash(JSON.stringify(history)) }), { mode: 0o600, flag: "wx" });
  sync(temp);
  renameSync(temp, path);
  sync(dir);
}

// During discovery outages, a unique prior endpoint binding can only veto
// work. Never use it for a thread read, a write to T3 or proof of ownership.
function priorEnvironment(root: string, binding: string): string {
  const matches: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const file = join(dir, binding);
    if (!existsSync(file)) continue;
    const st = lstatSync(file);
    requireSafe(!(lstatSync(dir).mode & 0o077) && st.isFile() && !(st.mode & 0o077), "unsafe binding");
    const id = readFileSync(file, "utf8");
    requireSafe(hash(id) === entry.name, "damaged binding");
    matches.push(id);
  }
  requireSafe(matches.length === 1, "unknown environment");
  return matches[0]!;
}

export async function receiptStore(client: External, root = join(process.env.HOME || homedir(), ".local", "state", "omnislash", "builder-snooze")) {
  const binding = "endpoint-" + hash(t3BaseUrl());
  const { environment, supported } = await bounded(async signal => {
    try {
      const environment = await client.sweepEnvironment(signal);
      requireSafe(validId(environment), "unknown environment");
      return { environment, supported: true };
    } catch {
      // A missing sweep capability must not erase listed overrides. Only read
      // the environment identity, never a thread, on this path.
      signal.throwIfAborted();
      const { environmentId } = await client.callTool<{ environmentId: string }>("t3_environment_read", {}, signal);
      requireSafe(validId(environmentId), "unknown environment");
      return { environment: environmentId, supported: false };
    }
  }).catch(() => ({ environment: priorEnvironment(root, binding), supported: false }));
  requireSafe(validId(environment), "unknown environment");
  const dir = join(root, hash(environment));
  const tracked = new Map<string, Receipt>();
  const damaged = new Set<string>();
  if (existsSync(dir)) {
    const st = lstatSync(dir);
    requireSafe(st.isDirectory() && !(st.mode & 0o077), "unsafe receipt directory");
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const receipt = load(join(dir, name), environment).at(-1)!;
        if (name !== hash(receipt.threadId) + ".json") damaged.add(hash(receipt.threadId));
        else tracked.set(receipt.threadId, receipt);
      } catch {
        damaged.add(name.slice(0, -5));
      }
    }
  }
  return { client, environment, supported, binding, dir, tracked, damaged: (id: string) => damaged.has(hash(id)) };
}

export async function snoozeBuilder(opts: {
  store: Awaited<ReturnType<typeof receiptStore>>;
  id: string;
  listings: { at: number; thread: T3ThreadSummary & Partial<Header> }[];
  dryRun: boolean;
  now: () => number;
} & ({ evidenceOnly: true } | {
  evidenceOnly?: false;
  inspect: Inspect;
  refresh: () => Promise<Inspect>;
  timeoutMs?: number;
})): Promise<Result | "gone"> {
  const { id, dryRun, now, store: { client, environment, dir } } = opts;
  const path = join(dir, hash(id) + ".json");
  const lock = path + ".lock";
  let hold;
  let writing = false;
  let proposed: string | undefined;
  try {
    if (!dryRun) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      hold = acquireFileLock(lock, "exclusive", { strict: true, waitMs: 0 });
      requireSafe(hold, "receipt busy");
      chmodSync(lock, 0o600);
      const marker = join(dir, opts.store.binding);
      if (opts.store.supported && !existsSync(marker)) {
        const temp = marker + "." + randomUUID();
        writeFileSync(temp, environment, { mode: 0o600, flag: "wx" });
        sync(temp);
        renameSync(temp, marker);
        sync(dir);
      }
    }
    requireSafe(!opts.store.damaged(id), "damaged receipt");
    const history = existsSync(path) ? load(path, environment, id) : [];
    requireSafe(history.length || (!opts.store.tracked.has(id) && (!existsSync(lock) || !lstatSync(lock).size)), "lost receipt");
    const previous = history.at(-1);
    const persist = () => {
      if (dryRun) return;
      writing = true;
      save(dir, path, history);
      writing = false;
    };
    const stop = (reason: string) => {
      if (previous?.state === "confirmed" || previous?.state === "expired-visible") {
        previous.state = "suppressed";
        persist();
      }
      return kept(reason);
    };
    const suppressed = (run: string | null, deadline: number): Receipt =>
      ({ threadId: id, environment, run, state: "suppressed", deadline, fingerprint: hash(run ?? "") });
    // For an indefinite snooze, the last observation bounds visibility for
    // a later run. Suppression of the observed run itself never expires.
    const lowerBound = (until: number) => Number.isFinite(until) ? until : now();
    const beforeList = opts.store.tracked.get(id);
    const manual: Receipt[] = [];
    for (const { at, thread } of opts.listings) {
      const run = validId(thread.latestRunId) ? thread.latestRunId : null;
      // A list taken before another client wrote or renewed cannot prove a wake.
      if (thread.snoozed === false && thread.snoozedUntil === null && previous?.state === "confirmed"
        && beforeList?.state === "confirmed" && (!run || run === previous.run)
        && beforeList.run === previous.run && beforeList.deadline === previous.deadline && at < previous.deadline) {
        manual.push(suppressed(previous.run, previous.deadline));
      }
      if (thread.snoozed === true) {
        const until = typeof thread.snoozedUntil === "string" ? Date.parse(thread.snoozedUntil) : NaN;
        if (until !== beforeList?.deadline && until !== previous?.deadline) manual.push(suppressed(run, lowerBound(until)));
      }
    }
    const unresolved = history.find(r => r.run === null);
    let identifiedRun: string | undefined;
    let override = false;
    let gone = false;
    const sawHeader = (h: Header, run: string | null) => {
      if (run) identifiedRun ??= run;
      gone = h.settled === true || h.archived === true;
      const until = typeof h.snoozedUntil === "string" ? Date.parse(h.snoozedUntil) : NaN;
      // A listed deadline can be stale by the time we acquire the lock. An
      // unchanged interval can also outlive its run. Neither is evidence of a
      // manual snooze on the next run. Only a confirmed same-run receipt can renew.
      const observed = h.snoozed === true ? lowerBound(until) : null;
      if (observed !== null && observed !== previous?.deadline) manual.push(suppressed(run, observed));
      if (previous && (previous.run !== run || (h.snoozed && previous.deadline !== until)
        || (h.snoozed === false && now() < previous.deadline))) override = true;
    };
    const recordManual = (entry: Receipt) => {
      const existing = history.find(r => r.run === entry.run);
      if (existing) {
        if (existing.state !== "reserved") existing.state = "suppressed";
        existing.deadline = Math.max(existing.deadline, entry.deadline);
      } else history.push(entry);
    };
    const suppressManual = (observedRun = identifiedRun) => {
      if (unresolved && observedRun) {
        history.splice(history.indexOf(unresolved), 1);
        manual.push(unresolved);
      }
      for (const entry of manual) recordManual(entry.run === null && observedRun ? suppressed(observedRun, entry.deadline) : entry);
      persist();
      return kept("manual snooze");
    };
    const expired = (entry: Receipt) => {
      entry.state = "expired-visible";
      entry.visibleSince = now();
      persist();
      return kept("expired, first visible observation");
    };
    const unavailable = (err: unknown) => {
      if (gone) {
        if (manual.length || unresolved) suppressManual();
        else if (override) stop("snooze changed");
        return "gone" as const;
      }
      if (unresolved || manual.length) return suppressManual();
      if (err instanceof Blocked || override) return stop(err instanceof Blocked ? err.message : "snooze changed");
      return kept(err instanceof Timeout ? err.message : "snooze checks unavailable");
    };
    if (opts.evidenceOnly || !opts.store.supported) return manual.length ? suppressManual() : kept("snooze capability unavailable");
    if (opts.listings.some(({ thread }) => thread.status !== "completed" || thread.activeRunId != null
      || (thread.pendingRequestCount != null && thread.pendingRequestCount !== 0)
      || (thread.pendingBackgroundTasks != null && !empty(thread.pendingBackgroundTasks))
      || (thread.pendingQuestionRequestIds != null && !empty(thread.pendingQuestionRequestIds))
      || (thread.blockedOnThreadWait != null && thread.blockedOnThreadWait !== false)
      || (thread.pinned != null && thread.pinned !== false)
      || thread.lastErrorClass != null || thread.lastErrorCode != null || thread.usageLimitResetAt != null
      || !writableThread(thread) || thread.archived === true || ("archivedAt" in thread && thread.archivedAt != null)
      || ("settledAt" in thread && thread.settledAt != null))) {
      return manual.length ? suppressManual() : stop("protected listing");
    }
    let verify = opts.inspect;
    const pass = (fresh: boolean) => bounded(async signal => {
      const inspect = fresh ? await opts.refresh() : opts.inspect;
      signal.throwIfAborted();
      verify = inspect;
      return observe(client, id, now, inspect, signal, sawHeader);
    }, opts.timeoutMs);
    let first: Observation;
    try { first = await pass(false); } catch (err) {
      return unavailable(err);
    }
    if (unresolved || manual.length) return suppressManual(first.run);
    const same = previous?.run === first.run;
    if (!same && history.some(r => r.run === first.run)) return kept("previously attempted run");
    if (same && (previous.state === "reserved" || previous.state === "suppressed")) return kept("unconfirmed or suppressed run");
    if (same && previous.fingerprint !== first.fingerprint) return stop("activity or ownership changed");
    const renewal = same && first.until !== null;
    if (first.until !== null && (!renewal || previous?.deadline !== first.until || previous.state !== "confirmed")) {
      return stop("manual or unverified snooze");
    }
    if (!same && history.some(entry => now() < entry.deadline + interval)) return stop("new run visibility interval");
    if (same && !renewal) {
      if (override || now() < previous.deadline) return stop("early wake");
      if (previous.state === "confirmed") return expired(previous);
      if (now() < previous.visibleSince! + 25 * minute) return kept("expired, visible interval");
    }
    if (renewal && first.until! - now() > 10 * minute) {
      return { ...kept("outside renewal window"), snoozedUntil: new Date(first.until!).toISOString() };
    }
    let fresh: Observation;
    try { fresh = await pass(true); } catch (err) {
      return unavailable(err);
    }
    const at = now();
    if (unresolved || manual.length) return suppressManual(fresh.run);
    if (fresh.run !== first.run || fresh.fingerprint !== first.fingerprint) return stop("changed during checks");
    if (renewal && previous && !override && at >= previous.deadline) {
      return fresh.until === null ? expired(previous) : kept("expired during checks");
    }
    if (fresh.until !== first.until || (renewal && first.until! - at > 10 * minute)) return stop("changed snooze");
    const deadline = at + interval;
    const snoozedUntil = new Date(deadline).toISOString();
    const reason = renewal ? "verified renewal" : "verified completed builder";
    if (dryRun) return { action: "would-snooze", reason, snoozedUntil, rule: null };
    proposed = snoozedUntil;
    const receipt: Receipt = { environment, threadId: id, run: first.run, fingerprint: first.fingerprint, deadline, state: "reserved" };
    if (same) history.pop();
    history.push(receipt);
    writing = true;
    save(dir, path, history);
    // A longer interval seen on readback is a lower bound for the next run's
    // visibility window, even if a later page fails. Never claim ownership of it.
    let conflictingDeadline = false;
    try {
      await bounded(async signal => {
        const response = await client.callTool<{ sequence: number }>("t3_thread_organize", { threadId: id, action: "snooze", snoozedUntil }, signal);
        requireSafe(Number.isSafeInteger(response.sequence), "missing confirmation");
        const check = await observe(client, id, now, verify, signal, (h, run) => {
          if (h.snoozed !== true) return;
          const observed = lowerBound(typeof h.snoozedUntil === "string" ? Date.parse(h.snoozedUntil) : NaN);
          if (observed === deadline) return;
          conflictingDeadline = true;
          receipt.deadline = Math.max(receipt.deadline, observed);
          if (run !== receipt.run) {
            recordManual(suppressed(run, observed));
          }
        });
        requireSafe(check.until === deadline && check.run === first.run && check.fingerprint === first.fingerprint, "conflicting readback");
      }, opts.timeoutMs);
    } catch (err) {
      if (conflictingDeadline) save(dir, path, history);
      throw err;
    }
    receipt.state = "confirmed";
    save(dir, path, history);
    return { action: renewal ? "renewed" : "snoozed", reason, snoozedUntil, rule: null };
  } catch {
    return writing ? { action: "failed", rule: null, reason: "snooze or receipt unconfirmed", ...(proposed ? { snoozedUntil: proposed } : {}) } : kept("unavailable receipt");
  } finally {
    hold?.release();
  }
}
