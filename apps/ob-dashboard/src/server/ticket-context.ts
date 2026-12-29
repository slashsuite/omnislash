import { heldPhase } from "../../../../platform/state-machine/src/spinoff-phase.ts";
import { computeProgress } from "../../../cli/src/commands/roadmap.ts";
import { and, eq, inArray, or } from "../../../cli/src/db/orm.ts";
import type { Store } from "../../../cli/src/db/store.ts";
import { tagsForItems } from "../../../cli/src/items.ts";
import { refsFor } from "../../../cli/src/refs.ts";
import type { ItemDetail, TicketProgress, TicketRow } from "../../../../platform/dashboard-kit/src/lib/types.ts";
import { inFlight, placeRow, type MachineRowInput } from "../lib/machine.ts";

type Row = TicketRow & { type: string; closed_at: string | null; block_reason: string | null; block_owner: string | null };
type Run = MachineRowInput & { complexity: number | null; tier: string | null; agent: string | null; verdict: string | null; reason: string | null };
type Edge = { member: string; parent: string; position: number | null };

function summary({ id, ref, title, status }: TicketRow): TicketRow {
  return { id, ref, title, status };
}

async function progress(store: Store, items: Row[]) {
  const { spinoff: run, itemLink: link, item } = store.t;
  const result = new Map<string, TicketProgress>();
  for (let i = 0; i < items.length; i += 300) {
    const batch = items.slice(i, i + 300);
    const ids = batch.map(r => r.id);
    const tags = await tagsForItems(store, ids);
    const runs = await store.q.select({
      id: run.id, item_id: run.item_id, ticket_ref: run.ticket_ref, agent: run.agent_id, phase: run.phase,
      complexity: run.complexity, tier: run.tier, trial_leg: run.trial_leg,
      status: run.status, error: run.error, verdict: run.verdict, reason: run.verdict_reason,
    }).from(run).where(or(inArray(run.item_id, ids), inArray(run.ticket_ref, batch.map(r => r.ref ?? r.id)))) as Run[];
    // A stale reference must never override a recorded item identity.
    const byRef = new Map(batch.map(r => [r.ref ?? r.id, r.id]));
    const latest = new Map<string, Run>();
    const matched = runs.filter(r => !r.item_id || ids.includes(r.item_id))
      .map(r => ({ ...r, phase: heldPhase(r.status, r.phase) }));
    for (const run of matched) {
      const id = run.item_id ?? byRef.get(run.ticket_ref);
      if (id && (latest.get(id)?.id ?? -1) < run.id) latest.set(id, run);
    }
    // The dispatch rating survives closure. Its phase and agent do not.
    const live = inFlight(matched,
      batch.map(r => ({ ...r, ref: r.ref ?? r.id, closed: !!computeProgress([r]).done })));
    // The machine returns newest first. An outstanding merge call on either
    // live leg takes precedence over the other leg's work.
    const byId = new Map<string, Run>();
    for (const { item, row } of live) {
      if (!byId.has(item.id) || row.phase === "owner_merge_call") byId.set(item.id, row);
    }
    const dependencies = await store.q.select({ target: link.toItem, id: item.id, ref: item.ref,
      status: item.status, closed_at: item.closed_at }).from(link).innerJoin(item, eq(item.id, link.fromItem))
      .where(and(eq(link.relType, "blocks"), inArray(link.toItem, ids))) as (Pick<Row, "id" | "ref" | "status" | "closed_at"> & { target: string })[];
    for (const row of batch) {
      const dispatch = latest.get(row.id);
      const active = byId.get(row.id);
      const runTags = tags.get(row.id) ?? [];
      const closed = !!computeProgress([row]).done;
      const phase = active ? placeRow({ status: active.status, phase: active.phase ?? null,
        spike: runTags.includes("spike"), builderStatus: null, verdict: active.verdict }) : null;
      const blockers: string[] = [];
      if (!closed) {
        if (row.status === "blocked") blockers.push([row.block_reason || "Blocked", row.block_owner].filter(Boolean).join(" · "));
        for (const dep of dependencies) {
          if (dep.target === row.id && dep.id !== row.id && !computeProgress([dep]).done) blockers.push(dep.ref ?? dep.id);
        }
        if (active?.verdict === "blocked") blockers.push(active.reason || "Blocked");
      }
      result.set(row.id, {
        complexity: dispatch?.complexity ?? null, tier: dispatch?.tier ?? null,
        runId: active?.id ?? null, phase, agent: active?.status === "launched" ? active.agent : null,
        verdict: active?.verdict ?? null, reason: active?.reason ?? null, blockers: [...new Set(blockers)],
        decision: closed ? null : phase === "owner_merge_call" ? "merge" : runTags.includes("needs-owner") ? "owner" : null,
      });
    }
  }
  return result;
}

/** Only the project directory needs the whole project's index. Ordinary detail reads stay one hop deep. */
export async function enrichTicket(store: Store, detail: ItemDetail, directory?: string): Promise<ItemDetail> {
  const { item, itemLink: link } = store.t;
  const listing = !!detail.project && (directory === "epics" || directory === "ungrouped");
  const edges = detail.project ? await store.q.select({ member: link.fromItem, parent: link.toItem, position: link.position })
    .from(link).innerJoin(item, eq(item.id, link.fromItem))
    .where(and(eq(item.project_id, detail.project), eq(link.relType, "roadmap_member"),
      listing ? undefined : or(eq(link.fromItem, detail.id), eq(link.toItem, detail.id)))) as Edge[] : [];
  const ids = [...new Set([detail.id, ...edges.flatMap(e => [e.member, e.parent])])];
  const rows = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = await store.q.select({ id: item.id, ref: item.ref, title: item.title, type: item.type,
      status: item.status, closed_at: item.closed_at, block_reason: item.block_reason, block_owner: item.block_owner })
      .from(item).where(and(detail.project ? eq(item.project_id, detail.project) : undefined,
        listing ? undefined : inArray(item.id, ids.slice(i, i + 400)))) as Row[];
    for (const row of batch) rows.set(row.id, row);
    if (listing) break;
  }
  const parents = new Map<string, Row>();
  const members = new Map<string, Row>();
  const epics = new Set([...rows.values()].filter(r => r.type === "roadmap").map(r => r.id));
  const grouped = new Set<string>();
  edges.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || Number(a.member) - Number(b.member));
  for (const edge of edges) {
    const parent = rows.get(edge.parent);
    const member = rows.get(edge.member);
    if (!parent || !member || parent === member || !["roadmap", "task"].includes(parent.type)) continue;
    epics.add(parent.id);
    grouped.add(member.id);
    if (member.id === detail.id) parents.set(parent.id, parent);
    if (parent.id === detail.id) members.set(member.id, member);
  }
  const ordered = [...members.values()];
  const state = await progress(store, [rows.get(detail.id)!, ...ordered]);
  const links = detail.links.filter(l => l.rel_type !== "roadmap_member");
  const refs = new Map<string, string>();
  for (let i = 0; i < links.length; i += 400) {
    for (const [id, ref] of await refsFor(store, links.slice(i, i + 400).map(l => l.other))) refs.set(id, ref);
  }
  return {
    ...detail,
    links: links.map(l => ({ ...l, other: refs.get(l.other) ?? l.other })),
    context: {
      current: state.get(detail.id)!,
      parents: [...parents.values()].map(summary),
      epic: epics.has(detail.id) ? {
        done: computeProgress(ordered).done,
        members: ordered.map(r => ({ ...summary(r), ...state.get(r.id)! })),
      } : null,
      ...(listing ? { directory: [...rows.values()].filter(r => directory === "epics" ? epics.has(r.id)
        : !epics.has(r.id) && !grouped.has(r.id) && ["task", "linear_ref"].includes(r.type))
        .sort((a, b) => Number(b.id) - Number(a.id)).map(summary) } : {}),
    },
  };
}
