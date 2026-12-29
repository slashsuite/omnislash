import type { Store } from "../../../cli/src/db/store.ts";
import { blocksLinks, getItem, queryItems, type ItemRow } from "../../../cli/src/items.ts";
import { listProjects } from "../../../cli/src/project.ts";
import { isProjectHeld } from "../../../cli/src/project-status.ts";
import { isClosedStatus } from "../../../cli/src/status.ts";
import { listAgents } from "../../../../platform/cli-coord/src/agent.ts";
import { listLiveSpinoffs, type LiveSpinoff } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import { spikeAwaitsOwner } from "../../../../platform/cli-coord/src/spinoff-spike.ts";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { queueView } from "../../../../platform/dashboard-kit/src/server/queue.ts";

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
      all: ProjectGroup;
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

function workState(status: string, row: LiveSpinoff | undefined, waitsOnOwner: boolean): { section: FocusSection; label: string } | null {
  if (waitsOnOwner) return { section: "review", label: "Owner review" };
  if (row?.phase === "owner_merge_call") return { section: "review", label: "Owner decision" };
  if (row?.phase === "gating") return { section: "review", label: "Gate review" };
  if (row?.phase === "reviewing") return { section: "review", label: "PR review" };
  if (row?.phase === "pr_ci") return { section: "active", label: "PR checks" };
  if (row?.phase === "updating_pr") return { section: "active", label: "Updating PR" };
  if (row?.status === "ready-for-gate") return { section: "review", label: "Handed off" };
  switch (status) {
    case "ready": return { section: "review", label: "Review" };
    case "merged": return { section: "review", label: "Merged · closure pending" };
    case "qa_ready":
    case "qa": return { section: "review", label: "QA review" };
    case "qa_rework": return { section: "review", label: "QA rework" };
  }
  if (row?.status === "launching" || row?.status === "launched" || status === "in_progress") {
    const label = row?.verdict === "blocked" || status === "blocked" ? "Blocked" : row?.status === "launching" ? "Launching" : "In progress";
    return { section: "active", label };
  }
  if (status === "open" || status === "blocked") return { section: "next", label: status === "blocked" ? "Blocked" : "Open" };
  return null;
}

export async function focusView(store: Store, identity: Identity, now = new Date()): Promise<FocusView> {
  const { handle, timeZone } = identity;
  const date = dateKey(now, timeZone);
  const plans = await queryItems(store, { open: true, tag: `day-focus:${handle}` });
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

  const tag = `focus:${handle}`;
  const [queue, projects, closed, spinoffs, agents, links] = await Promise.all([
    queueView(store),
    listProjects(store),
    queryItems(store, { status: "done", tag }),
    listLiveSpinoffs(store),
    listAgents(store),
    blocksLinks(store),
  ]);
  const teamProjects = new Set(queue.group.projects.map((p) => p.id));
  const visible = new Set(projects.filter((p) => teamProjects.has(p.id) && !isProjectHeld(p)).map((p) => p.id));
  const open = queue.bands.flatMap((band) => band.items.flatMap((item) =>
    item.id !== current.item.id && item.tags.includes(tag) ? [{ ...item, band: band.name }] : [],
  ));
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
  const rowsById = new Map<string, LiveSpinoff>();
  const rowsByRef = new Map<string, LiveSpinoff>();
  for (const row of spinoffs) {
    // An explicit item id wins over any legacy ref-only match, including ref collisions after a move.
    if (row.item_id && !rowsById.has(row.item_id)) rowsById.set(row.item_id, row);
    if (!row.item_id && !rowsByRef.has(row.ticket_ref)) rowsByRef.set(row.ticket_ref, row);
  }
  const human = new Set(agents
    .filter((a) => a.ticket && (a.status === "needs-human" || a.status === "manual-review"))
    .map((a) => a.ticket));
  const blockedDetails = new Map(await Promise.all(open.filter((item) => item.status === "blocked").map(async (item) =>
    [item.id, (await getItem(store, item.id))?.block_reason ?? null] as const,
  )));
  const rows: FocusTicket[] = open.flatMap((item) => {
    const row = rowsById.get(item.id) ?? rowsByRef.get(item.ref ?? item.id);
    const waiting = spikeAwaitsOwner(item.tags) || human.has(item.ref ?? item.id);
    const classified = workState(item.status, row, waiting);
    if (!classified) return [];
    const blockers = dependencies.get(item.id) ?? [];
    return [{
      ...ticket(item),
      ...classified,
      label: classified.label === "Open" && blockers.length ? "Dependency open" : classified.label,
      project: item.project.id,
      priority: item.band,
      blockReason: blockedDetails.get(item.id),
      blockedVerdict: row?.verdict === "blocked",
      dependencies: blockers,
    }];
  });
  const localTime = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
  for (const item of closed.sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""))) {
    if (!item.project_id || !visible.has(item.project_id) || (item.type !== "task" && item.type !== "linear_ref") || !item.closed_at) continue;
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
    groups: queue.groups, all: queue.group, rows,
  };
}

function ticket(item: Ticket): Ticket {
  const { id, ref, title, status } = item;
  return { id, ref, title, status };
}
