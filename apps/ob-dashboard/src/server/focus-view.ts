import { basename, isAbsolute } from "node:path";
import { and, desc, eq, inArray, or, sql } from "../../../cli/src/db/orm.ts";
import type { Store } from "../../../cli/src/db/store.ts";
import { blocksLinks, getItem, queryItems, type ItemRow } from "../../../cli/src/items.ts";
import { listProjects, parseRemote, type Project } from "../../../cli/src/project.ts";
import { isProjectHeld } from "../../../cli/src/project-status.ts";
import { normalizeRef } from "../../../cli/src/refs.ts";
import { isClosedStatus } from "../../../cli/src/status.ts";
import { listAgents } from "../../../../platform/cli-coord/src/agent.ts";
import { builderIdOf, legRef } from "../../../../platform/cli-coord/src/clean-repo.ts";
import { ticketLeaseKey } from "../../../../platform/cli-coord/src/lease.ts";
import { IN_FLIGHT } from "../../../../platform/cli-coord/src/spinoff-vocab.ts";
import { heldPhase } from "../../../../platform/state-machine/src/spinoff-phase.ts";
import { spikeAwaitsOwner } from "../../../../platform/cli-coord/src/spinoff-spike.ts";
import type { GroupProject, ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { queueView } from "../../../../platform/dashboard-kit/src/server/queue.ts";
import type { GroupSearch } from "../components/GroupPicker.tsx";

export type FocusSection = "next" | "active" | "review" | "done";
type Identity = { handle: string; timeZone: string };
type Ticket = { id: string; ref: string | null; title: string; status: string };
type FocusPlan = Ticket & { goal: string };
export type FocusTicket = Ticket & {
  section: FocusSection;
  project: string;
  label: string;
  priority?: string | undefined;
  blockReason?: string | null | undefined;
  blockedVerdict?: boolean | undefined;
  dependencies: Ticket[];
};

export type FocusView =
  | { state: "unavailable" }
  | { state: "missing" | "stale"; handle: string; date: string; timeZone: string; previousDate?: string | undefined }
  | {
      state: "current";
      handle: string;
      date: string;
      timeZone: string;
      plan: FocusPlan;
      groups: ProjectGroup[];
      group: ProjectGroup;
      project: GroupProject | null;
      rows: FocusTicket[];
    };

export function focusIdentity(
  person: { email: string; staff: unknown } | undefined,
  env: Record<string, string | undefined>,
): Identity | null {
  const email = env.OMNISLASH_FOCUS_EMAIL?.trim().toLowerCase();
  const handle = env.OMNISLASH_FOCUS_HANDLE?.trim();
  const timeZone = env.OMNISLASH_FOCUS_TIME_ZONE?.trim();
  if (!email || !person?.staff || person.email.toLowerCase() !== email || !handle || !/^[a-z0-9][a-z0-9_-]*$/.test(handle) || !timeZone) return null;
  try {
    return { handle, timeZone: new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone };
  } catch {
    return null;
  }
}

function dateKey(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const read = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${read("year")}-${read("month")}-${read("day")}`;
}

type Leg = {
  item_id: string | null;
  ticket_ref: string;
  repo: string;
  status: string;
  phase: string | null;
  verdict: string | null;
};

function repoMatches(repo: string, project: Project) {
  const name = isAbsolute(repo) ? basename(repo) : repo;
  if (name === project.id || name === project.name) return true;
  const remote = project.git_remote && parseRemote(project.git_remote);
  return !!remote && repo.toLowerCase() === `${remote.org}/${remote.repo}`.toLowerCase();
}

async function activity(store: Store, eligible: Map<string, Project>, open: (Ticket & { project: { id: string } })[]) {
  const legs = new Map<string, Leg[]>();
  const human = new Set<string>();
  if (!open.length) return { legs, human };

  const projects = new Map(open.map(item => [item.id, item.project.id]));
  const refs = new Map<string, string | null>();
  const ids = [...projects.keys()];
  const aliases = store.t.itemRef;
  const names = await store.q.select({ ref: aliases.ref, id: aliases.item_id }).from(aliases).where(inArray(aliases.item_id, ids));
  for (const { id, ref } of [...open, ...names]) {
    for (const key of [id, ref]) {
      if (key) refs.set(key, refs.has(key) && refs.get(key) !== id ? null : id);
    }
  }
  const resolve = (ref: string) => refs.get(normalizeRef(ref) ?? ref.trim());
  // Legacy rows can record a checkout path instead of a project id. Leave briefs and errors on the server.
  const t = store.t.spinoff;
  const [records, agents] = await Promise.all([
    store.q.select({
      agent_id: t.agent_id, branch: t.branch, trial_leg: t.trial_leg, item_id: t.item_id, ticket_ref: t.ticket_ref,
      repo: t.repo, status: t.status, phase: t.phase, verdict: t.verdict,
    }).from(t).where(or(
      inArray(t.status, [...IN_FLIGHT]),
      and(eq(t.status, "merged"), or(inArray(t.item_id, ids), sql`${t.item_id} is null`)),
    )).orderBy(desc(t.id)),
    listAgents(store),
  ]);
  const requests = new Map<string, string>();
  for (const agent of agents) {
    if (agent.ticket && (agent.status === "needs-human" || agent.status === "manual-review")) {
      requests.set(agent.id, agent.ticket);
    }
  }
  const assignments = new Map<string, string | null>();
  for (const row of records) {
    const legacy = row.item_id ? null : resolve(row.ticket_ref);
    const project = legacy && eligible.get(projects.get(legacy)!);
    const id = row.item_id ?? (project && repoMatches(row.repo, project) ? legacy : null);
    // A reused ref on an agent cannot override the item recorded on its live assignment.
    if (row.status !== "merged") {
      const agent = builderIdOf(row);
      const previous = assignments.get(agent);
      assignments.set(agent, previous === undefined || previous === id ? id : null);
      // Registration gives leg B a separate lease ticket. Undo that spelling only for its live assignment.
      const request = requests.get(agent);
      if (request && row.trial_leg === "b" && row.status !== "pending" &&
          ticketLeaseKey(request) === ticketLeaseKey(legRef(row.ticket_ref, "b"))) {
        requests.set(agent, row.ticket_ref);
      }
    }
    if (!id || !projects.has(id)) continue;
    const matches = legs.get(id) ?? [];
    matches.push({ ...row, phase: heldPhase(row.status, row.phase) });
    legs.set(id, matches);
  }
  for (const [agent, ticket] of requests) {
    const id = resolve(ticket);
    if (id && (!assignments.has(agent) || assignments.get(agent) === id)) human.add(id);
  }
  return { legs, human };
}

function workState(status: string, legs: Leg[], owner: boolean, human: boolean): { section: FocusSection; label: string } | null {
  if (owner) return { section: "review", label: "Owner review" };
  if (human) return { section: "active", label: "Human intervention" };
  // A parallel build still in flight takes precedence over a review or a landing on another leg.
  const working = legs.find(r => r.status === "launched" && r.phase !== "reviewing");
  if (working?.phase === "pr_ci") return { section: "active", label: "PR checks" };
  if (working?.phase === "updating_pr") return { section: "active", label: "Updating PR" };
  if (working) return { section: "active", label: working.verdict === "blocked" || status === "blocked" ? "Blocked" : "In progress" };
  if (legs.some(r => r.status === "launching")) return { section: "active", label: "Launching" };
  if (legs.some(r => r.status === "pending")) return { section: "active", label: "Queued" };
  const review = legs.find(r => r.status !== "merged");
  if (review?.phase === "owner_merge_call") return { section: "review", label: "Owner decision" };
  if (review?.phase === "gating") return { section: "review", label: "Gate review" };
  if (review?.phase === "reviewing") return { section: "review", label: "Builder review" };
  if (review) return { section: "review", label: "Handed off" };
  switch (status) {
    case "ready": return { section: "review", label: "Review" };
    case "merged": return { section: "review", label: "Merged · closure pending" };
    case "qa_ready":
    case "qa": return { section: "review", label: "QA review" };
    case "qa_rework": return { section: "review", label: "QA rework" };
  }
  if (status === "in_progress") return { section: "active", label: "In progress" };
  if (legs.length) return { section: "review", label: "Merged · closure pending" };
  if (status === "open" || status === "blocked") return { section: "next", label: status === "blocked" ? "Blocked" : "Open" };
  return null;
}

export async function focusView(store: Store, identity: Identity, now = new Date(), scope: GroupSearch = {}): Promise<FocusView> {
  const { handle, timeZone } = identity;
  const date = dateKey(now, timeZone);
  const [projects, candidates] = await Promise.all([
    listProjects(store), queryItems(store, { open: true, tag: `day-focus:${handle}` }),
  ]);
  // The plan and visible predecessors span teams even when the work list is narrowed.
  const visible = new Map(projects.filter(p => !isProjectHeld(p)).map(p => [p.id, p]));
  const plans = candidates.filter(item => item.project_id && visible.has(item.project_id));
  const dated = plans.flatMap((item) => {
    const match = /^Focus for (\d{4}-\d{2}-\d{2}):\s*(\S.*)$/u.exec(item.title);
    if (!match) return [];
    const day = match[1]!;
    const parsed = new Date(`${day}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
      ? [{ item, day, goal: match[2]! }] : [];
  });
  const current = dated.filter((p) => p.day === date).sort((a, b) =>
    b.item.created_at.localeCompare(a.item.created_at) || a.item.id.localeCompare(b.item.id),
  )[0];
  if (!current) {
    const previousDate = dated.map((p) => p.day).filter((day) => day < date).sort().at(-1);
    return { state: plans.length ? "stale" : "missing", date, handle, timeZone, previousDate };
  }

  // Queue computes dependency priority inside the selected scope. Ignore stale project links.
  const project = projects.find(p => p.id === scope.project || p.name === scope.project);
  const queue = await queueView(store, { team: scope.team, project: project?.id });
  const scoped = new Set(queue.project ? [queue.project.id] : queue.group.projects.map(p => p.id));
  const tag = `focus:${handle}`;
  const queued = queue.bands.flatMap((band) => band.items.flatMap((item) =>
    visible.has(item.project.id) && item.id !== current.item.id && item.tags.includes(tag) ? [{ ...item, band: band.name }] : [],
  ));
  const [closed, { legs, human }, links] = await Promise.all([
    queryItems(store, { status: "done", tag }), activity(store, visible, queued), blocksLinks(store),
  ]);
  // A ticket can close after the queue snapshot. The later read supersedes its open state.
  const closedIds = new Set(closed.map(item => item.id));
  const open = queued.filter(item => !closedIds.has(item.id));
  const openIds = new Set(open.map((i) => i.id));
  const dependencyLinks = links.filter((edge) => openIds.has(edge.to));
  const predecessors = new Map((await Promise.all(
    [...new Set(dependencyLinks.map((edge) => edge.from))].map((id) => getItem(store, id)),
  )).filter((item): item is ItemRow => Boolean(item?.project_id && visible.has(item.project_id) && !isClosedStatus(item.type, item.status)))
    .map((item) => [item.id, ticket(item)]));
  const dependencies = new Map<string, Ticket[]>();
  for (const edge of dependencyLinks) {
    const predecessor = predecessors.get(edge.from);
    if (!predecessor) continue;
    const existing = dependencies.get(edge.to) ?? [];
    existing.push(predecessor);
    dependencies.set(edge.to, existing);
  }
  const blockedDetails = new Map(await Promise.all(open.filter((item) => item.status === "blocked").map(async (item) =>
    [item.id, (await getItem(store, item.id))?.block_reason ?? null] as const,
  )));
  const rows: FocusTicket[] = open.flatMap((item) => {
    const matches = legs.get(item.id) ?? [];
    const classified = workState(item.status, matches, spikeAwaitsOwner(item.tags), human.has(item.id));
    if (!classified) return [];
    const blockers = dependencies.get(item.id) ?? [];
    return [{
      ...ticket(item),
      ...classified,
      label: classified.label === "Open" && blockers.length ? "Dependency open" : classified.label,
      project: item.project.id,
      priority: item.band,
      blockReason: blockedDetails.get(item.id),
      blockedVerdict: matches.some(r => r.status !== "merged" && r.verdict === "blocked"),
      dependencies: blockers,
    }];
  });
  const localTime = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
  for (const item of closed.sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""))) {
    if (!item.project_id || !scoped.has(item.project_id) || !visible.has(item.project_id) ||
        (item.type !== "task" && item.type !== "linear_ref") || !item.closed_at) continue;
    const closedAt = new Date(item.closed_at);
    if (!Number.isFinite(closedAt.getTime()) || dateKey(closedAt, timeZone) !== date) continue;
    rows.push({
      ...ticket(item), section: "done", project: item.project_id, dependencies: [],
      label: localTime.format(closedAt),
    });
  }
  return {
    state: "current", date, handle, timeZone,
    plan: { ...ticket(current.item), goal: current.goal },
    groups: queue.groups, group: queue.group, project: queue.project, rows,
  };
}

function ticket(item: Ticket): Ticket {
  const { id, ref, title, status } = item;
  return { id, ref, title, status };
}
