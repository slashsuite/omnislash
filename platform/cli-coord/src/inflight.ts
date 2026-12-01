// OS-356: `ob inflight`, every live builder and every live `ticket:` and `repo:` lease, with who dispatched it, the
// thread it was dispatched from and its age. A pure read composed from rows the caller already reaches: locally the
// whole store, over the API what GET /spinoffs, GET /leases and GET /projects return for the token, which the
// server has already cut to the granted projects. So this file filters nothing for scope; it only classifies.
import { builderIdOf, legRef } from "./clean-repo.ts";
import { leaseKeyClass, type LeaseStatusRow } from "./lease.ts";
import { IN_FLIGHT, spinoffStatusWord } from "./spinoff-vocab.ts";
import type { SpinoffRow } from "./commands/spinoff.ts";

/** The project fields inflight reads: the id a `repo:` key names, the key a ticket ref starts with. */
export interface InflightProject {
  id: string;
  name: string;
  key?: string | null;
}

interface InflightRow {
  id: number;
  ticket: string;
  status: string;
  branch: string;
  builder: string;
  project: string | null;
  user: string;
  thread: string | null;
  age_s: number | null;
}

interface InflightLease {
  resource: string;
  class: "ticket" | "repo";
  holder: string | null;
  project: string | null;
  user: string | null;
  thread: string | null;
  age_s: number | null;
}

export interface Inflight {
  rows: InflightRow[];
  leases: InflightLease[];
}

/** Whole seconds since `iso`, or null for a missing or unreadable time. Never negative. */
function ageSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const at = new Date(iso).getTime();
  return Number.isNaN(at) ? null : Math.max(0, Math.round((nowMs - at) / 1000));
}

/** The project a ticket ref belongs to: its letter prefix matched to a project key, any case. The match reads only the
 * start of the ref, so a trial leg's `-b` suffix never changes the answer. */
export function projectOfRef(ref: string, projects: readonly InflightProject[]): InflightProject | null {
  const m = /^([a-z]+)-\d+/i.exec(ref.trim());
  if (!m) return null;
  const prefix = m[1]!.toUpperCase();
  return projects.find((p) => p.key?.toUpperCase() === prefix) ?? null;
}

/** A project's display name: its key, else its id. */
function shown(p: InflightProject | null): string | null {
  return p ? (p.key ?? p.id) : null;
}

/** The project `--project` names, by key, id or name in any case; null when none matches. */
export function findInflightProject(name: string, projects: readonly InflightProject[]): InflightProject | null {
  const want = name.trim().toLowerCase();
  return projects.find((p) => p.key?.toLowerCase() === want || p.id.toLowerCase() === want || p.name.toLowerCase() === want) ?? null;
}

/**
 * The in-flight rows and the live `ticket:` and `repo:` leases, each with its project, user, thread and age. A
 * row's user is its `dispatched_by`, or `owner` when none is recorded (the owner dispatched it). A lease takes its
 * user and thread from the live row whose builder holds it, and has neither when no live row does. `only` keeps
 * the entries of that one project; an entry with no project is then dropped. Pure.
 */
export function composeInflight(input: {
  spinoffs: readonly SpinoffRow[];
  leases: readonly LeaseStatusRow[];
  projects: readonly InflightProject[];
  nowMs?: number;
  only?: InflightProject | null;
}): Inflight {
  const nowMs = input.nowMs ?? Date.now();
  const byId = new Map(input.projects.map((p) => [p.id, p]));
  const keep = (p: InflightProject | null) => !input.only || (p !== null && p.id === input.only.id);

  const live = input.spinoffs.filter((r) => IN_FLIGHT.has(r.status));
  const byBuilder = new Map<string, SpinoffRow>();
  for (const r of live) if (!byBuilder.has(builderIdOf(r))) byBuilder.set(builderIdOf(r), r);

  const rows: InflightRow[] = [];
  for (const r of live) {
    const p = projectOfRef(r.ticket_ref, input.projects);
    if (!keep(p)) continue;
    rows.push({
      id: r.id,
      ticket: legRef(r.ticket_ref, r.trial_leg),
      status: spinoffStatusWord(r.status),
      branch: r.branch,
      builder: builderIdOf(r),
      project: shown(p),
      user: r.dispatched_by ?? "owner",
      thread: r.dispatcher_thread_id ?? null,
      age_s: ageSince(r.launched_at ?? r.request_at, nowMs),
    });
  }

  const leases: InflightLease[] = [];
  for (const l of input.leases) {
    if (l.expired) continue;
    const cls = leaseKeyClass(l.resource);
    if (cls !== "ticket" && cls !== "repo") continue;
    const value = l.resource.slice(l.resource.indexOf(":") + 1);
    const p = cls === "repo" ? (byId.get(value) ?? null) : projectOfRef(value, input.projects);
    if (!keep(p)) continue;
    const row = l.holder ? byBuilder.get(l.holder) : undefined;
    leases.push({
      resource: l.resource,
      class: cls,
      holder: l.holder,
      project: cls === "repo" && !p ? value : shown(p),
      user: row ? (row.dispatched_by ?? "owner") : null,
      thread: row?.dispatcher_thread_id ?? null,
      age_s: ageSince(l.acquired_at, nowMs),
    });
  }
  return { rows, leases };
}

/** `45s`, `12m`, `3h`, `2d`; `-` for no age. */
export function formatInflightAge(s: number | null): string {
  if (s === null) return "-";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** The human listing: one line per builder, then one per lease, tab separated like `ob agents`. */
function renderInflight(view: Inflight): string {
  if (view.rows.length === 0 && view.leases.length === 0) return "nothing in flight";
  const d = (v: string | null) => v ?? "-";
  const out: string[] = [];
  out.push(`builders (${view.rows.length})`);
  for (const r of view.rows) {
    out.push(`  ${r.ticket}\t${r.status}\t${d(r.project)}\t${r.user}\t${d(r.thread)}\t${formatInflightAge(r.age_s)}\trow ${r.id}`);
  }
  out.push(`leases (${view.leases.length})`);
  for (const l of view.leases) {
    out.push(`  ${l.resource}\t${d(l.holder)}\t${d(l.project)}\t${d(l.user)}\t${d(l.thread)}\t${formatInflightAge(l.age_s)}`);
  }
  return out.join("\n");
}

/** Print through `print` in the caller's mode: JSON `{rows, leases}`, quiet ids and resources, or the listing. */
export function emitInflight(view: Inflight, mode: string, print: (s: string) => void): void {
  if (mode === "json") print(JSON.stringify(view, null, 2));
  else if (mode === "quiet") print([...view.rows.map((r) => r.ticket), ...view.leases.map((l) => l.resource)].join("\n"));
  else print(renderInflight(view));
}
