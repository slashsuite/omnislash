// The one small read `ob spinoff sweep` decides from: what is live now, never the spinoff history. Served as
// `GET /spinoffs/live`, so a host that does not know it answers an error, which can never pass as "nothing is live".
import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DECISION_SOURCE, DECISION_TYPE } from "../../../apps/cli/src/decisions.ts";
import { asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { AppError } from "../../../apps/cli/src/errors.ts";
import { parsePayload, type EventRow } from "../../../apps/cli/src/events.ts";
import { settingFor } from "../../../apps/cli/src/settings.ts";
import { teamRoleOf } from "../../../apps/cli/src/team.ts";
import { leaseStatus } from "./lease.ts";
import { IN_FLIGHT } from "./spinoff-vocab.ts";

export interface LiveRow {
  id: number;
  ticket_ref: string;
  /** The stored status: pending, launching, launched or ready-for-gate. */
  status: string;
  repo: string;
  branch: string | null;
  worktree: string | null;
  trial_leg: string | null;
  /** When a handed-off row was last handed off, null when that is not known. Only a pull request that ended later ends the row. */
  handed_off_at: string | null;
}

export interface SpinoffLive {
  spinoffs: LiveRow[];
  /** The `worktree:` leases only. */
  leases: Array<{ resource: string; holder: string | null; expired: boolean }>;
  /** The threads of architect, sentinel and muse agent rows (expired ones too) and of open role runs. */
  role_threads: string[];
  /** Agent rows with a worktree, the role seats left out. */
  agents: Array<{ id: string; worktree: string }>;
}

/** A row's branch as git names it: no space around it and no `refs/heads/` before it. `""` when it names none. Pure. */
export function branchName(raw: string | null): string {
  return (raw ?? "").trim().replace(/^refs\/heads\//, "").trim();
}

/** Does a lease's or a row's worktree name a folder? `""`, `.` and `../` do not. */
const namesFolder = (raw: string) => /[^\s./]/.test(raw);

/** The answer, when every element of it is whole. One that is not could match no worktree, and so protect none. */
export function checkLive(answer: unknown): SpinoffLive {
  const live = answer as Record<keyof SpinoffLive, unknown> | null;
  const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  const orNull = (v: unknown) => v === null || typeof v === "string";
  const each = (list: unknown, ok: (x: Record<string, unknown>) => boolean) => Array.isArray(list) && list.every((x) => typeof x === "object" && x !== null && ok(x as Record<string, unknown>));
  const whole =
    each(live?.spinoffs, (r) => Number.isInteger(r.id) && text(r.ticket_ref) && text(r.status) && typeof r.repo === "string" && [r.branch, r.worktree, r.trial_leg, r.handed_off_at].every(orNull)) &&
    each(live?.leases, (l) => typeof l.resource === "string" && l.resource.startsWith("worktree:") && typeof l.expired === "boolean" && orNull(l.holder) && (l.expired || namesFolder(l.resource.slice("worktree:".length)))) &&
    Array.isArray(live?.role_threads) &&
    live.role_threads.every(text) &&
    each(live.agents, (a) => text(a.id) && typeof a.worktree === "string");
  if (!whole) throw new AppError("it is not a live-rows answer, or a part of it is malformed");
  const checked = answer as SpinoffLive;
  const blank = checked.spinoffs.find((r) => !branchName(r.branch) && !namesFolder(r.worktree ?? ""));
  if (blank) throw new AppError(`it is not a live-rows answer to delete by: spinoff #${blank.id} ${blank.ticket_ref} names no branch and no worktree`);
  return checked;
}

/**
 * Every other reader takes a broken `repo_checkouts` as empty. Here that would leave a configured checkout unprotected.
 */
async function checkCheckouts(s: Store): Promise<void> {
  const raw = await settingFor(s, "repo_checkouts");
  let map: unknown;
  try {
    map = JSON.parse(raw || "{}");
  } catch {
    map = null;
  }
  if (map === null || typeof map !== "object" || Array.isArray(map) || Object.values(map).some((v) => typeof v !== "string")) {
    throw new AppError("the repo_checkouts setting is not a JSON object of paths: fix it with ob config set");
  }
}

/** When each handed-off row was last handed off, from the decision trail. A row whose newest move is not a handoff has no entry. */
export async function latestHandoffs(s: Store, rows: Array<{ id: number; item_id: string | null; status: string }>): Promise<Map<number, { at: string; head: string | null }>> {
  const times = new Map<number, { at: string; head: string | null }>();
  const items = [...new Set(rows.flatMap((r) => (r.status === "ready-for-gate" && r.item_id ? [r.item_id] : [])))];
  if (items.length === 0) return times;
  const ev = s.t.event;
  const trail = (await s.q
    .select()
    .from(ev)
    .where(and(eq(ev.source, DECISION_SOURCE), eq(ev.type, DECISION_TYPE), inArray(ev.item_id, items)))
    .orderBy(asc(ev.ts), asc(ev.id))) as EventRow[];
  for (const e of trail) {
    const move = parsePayload<{ spinoff_row?: number; event?: string; note?: string }>(e);
    if (move.spinoff_row === undefined || !move.event) continue;
    if (move.event === "handoff") {
      // The CI summary appended by noteWithCi is a veto only, never proof of the upstream head.
      const head = move.note?.trimEnd().match(/(?:^|\n)ci: [^\n]* on ([a-f0-9]{7})(?:; [^\n]*)?$/)?.[1] ?? null;
      times.set(move.spinoff_row, { at: e.ts, head });
    } else times.delete(move.spinoff_row);
  }
  return times;
}

export async function spinoffLive(db: Database | Store): Promise<SpinoffLive> {
  const s = asStore(db);
  await checkCheckouts(s);
  const sp = s.t.spinoff;
  const ag = s.t.agent;
  const rr = s.t.roleRun;
  const rows = (await s.q
    .select({ id: sp.id, ticket_ref: sp.ticket_ref, status: sp.status, repo: sp.repo, branch: sp.branch, worktree: sp.worktree, trial_leg: sp.trial_leg, item_id: sp.item_id })
    .from(sp)
    .where(inArray(sp.status, [...IN_FLIGHT]))) as Array<Omit<LiveRow, "handed_off_at"> & { item_id: string | null }>;
  const handedOff = await latestHandoffs(s, rows);
  const agents = (await s.q.select({ id: ag.id, worktree: ag.worktree, session_id: ag.session_id }).from(ag)) as Array<{ id: string; worktree: string | null; session_id: string | null }>;
  const runs = (await s.q.select({ thread_id: rr.thread_id }).from(rr).where(isNull(rr.ended_at))) as Array<{ thread_id: string | null }>;
  const leases = await leaseStatus(s);
  const roleThreads = [...agents.filter((a) => teamRoleOf(a.id)).map((a) => a.session_id), ...runs.map((r) => r.thread_id)];
  return {
    spinoffs: rows.map(({ item_id: _, ...r }) => ({ ...r, handed_off_at: r.status === "ready-for-gate" ? (handedOff.get(r.id)?.at ?? null) : null })),
    leases: leases.filter((l) => l.resource.startsWith("worktree:")).map((l) => ({ resource: l.resource, holder: l.holder, expired: l.expired })),
    role_threads: [...new Set(roleThreads.filter((t): t is string => !!t))],
    agents: agents.flatMap((a) => (a.worktree && !teamRoleOf(a.id) ? [{ id: a.id, worktree: a.worktree }] : [])),
  };
}
