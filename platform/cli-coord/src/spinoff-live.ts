// The one small read `ob spinoff sweep` decides from: what is live now, never the spinoff history. Served as
// `GET /spinoffs/live`, so a host that does not know it answers an error, which can never pass as "nothing is live".
import type { Database } from "bun:sqlite";
import { inArray, isNull } from "drizzle-orm";
import { asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { AppError } from "../../../apps/cli/src/errors.ts";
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
  /** When the row launched, else when it was queued. A pull request that ended before this is not the row's. */
  since: string | null;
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

export async function spinoffLive(db: Database | Store): Promise<SpinoffLive> {
  const s = asStore(db);
  await checkCheckouts(s);
  const sp = s.t.spinoff;
  const ag = s.t.agent;
  const rr = s.t.roleRun;
  const rows = (await s.q
    .select({ id: sp.id, ticket_ref: sp.ticket_ref, status: sp.status, repo: sp.repo, branch: sp.branch, worktree: sp.worktree, request_at: sp.request_at, launched_at: sp.launched_at })
    .from(sp)
    .where(inArray(sp.status, [...IN_FLIGHT]))) as Array<Omit<LiveRow, "since"> & { request_at: string | null; launched_at: string | null }>;
  const agents = (await s.q.select({ id: ag.id, worktree: ag.worktree, session_id: ag.session_id }).from(ag)) as Array<{ id: string; worktree: string | null; session_id: string | null }>;
  const runs = (await s.q.select({ thread_id: rr.thread_id }).from(rr).where(isNull(rr.ended_at))) as Array<{ thread_id: string | null }>;
  const leases = await leaseStatus(s);
  const roleThreads = [...agents.filter((a) => teamRoleOf(a.id)).map((a) => a.session_id), ...runs.map((r) => r.thread_id)];
  return {
    spinoffs: rows.map(({ request_at, launched_at, ...r }) => ({ ...r, since: launched_at ?? request_at })),
    leases: leases.filter((l) => l.resource.startsWith("worktree:")).map((l) => ({ resource: l.resource, holder: l.holder, expired: l.expired })),
    role_threads: [...new Set(roleThreads.filter((t): t is string => !!t))],
    agents: agents.flatMap((a) => (a.worktree && !teamRoleOf(a.id) ? [{ id: a.id, worktree: a.worktree }] : [])),
  };
}
