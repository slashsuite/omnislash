import type { projectUsageDay, projectUsageLifetime } from "./usage-day";

type Day = ReturnType<typeof projectUsageDay>;
type Lifetime = ReturnType<typeof projectUsageLifetime>;
type RowGroup = { rowIndexes: number[] };
type TicketGroup = RowGroup & { project: string; ticket: string };
type HeadGroup = RowGroup & { head: string };
type PrGroup = RowGroup & { repo: string; number: number; heads: HeadGroup[] };
type LifecycleGroup = RowGroup & { role: string; stage: string };

function groupFor<Group>(groups: Map<string, Group>, key: readonly (string | number)[], create: () => Group): Group {
  const id = JSON.stringify(key);
  const existing = groups.get(id);
  if (existing !== undefined) return existing;
  const group = create();
  groups.set(id, group);
  return group;
}

function addRow(group: RowGroup, index: number) {
  if (group.rowIndexes.at(-1) !== index) group.rowIndexes.push(index);
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Index the original priced rows by verified evidence. Memberships are independent
 * per dimension. A combined view must match every selected dimension on one
 * verified fact in allocation.evidence. Never join independent groups by
 * intersecting row indexes to infer joint attribution.
 */
export function indexUsageDay(day: Day) {
  return { day, ...indexRows(day.rows) };
}

/** Index lifetime rows using the same independent verified memberships as daily rows. */
export function indexUsageLifetime(lifetime: Lifetime) {
  return { lifetime, ...indexRows(lifetime.rows) };
}

function indexRows(rows: Readonly<Day["rows"]>) {
  const tickets = new Map<string, TicketGroup>();
  const prs = new Map<string, Omit<PrGroup, "heads"> & { heads: Map<string, HeadGroup> }>();
  const lifecycle = new Map<string, LifecycleGroup>();
  const unlinked = { tickets: [] as number[], prs: [] as number[], lifecycle: [] as number[] };

  for (const [index, { allocation }] of rows.entries()) {
    let hasVerifiedFact = false;
    let hasVerifiedPr = false;
    for (const { confidence, project, ticket, role, stage, pr } of allocation.evidence) {
      if (confidence !== "verified") continue;
      hasVerifiedFact = true;
      addRow(groupFor(tickets, [project, ticket], () => ({ project, ticket, rowIndexes: [] })), index);
      addRow(groupFor(lifecycle, [role, stage], () => ({ role, stage, rowIndexes: [] })), index);
      if (pr) {
        hasVerifiedPr = true;
        const { repo, number, head } = pr;
        const group = groupFor(prs, [repo, number], () => ({ repo, number, heads: new Map(), rowIndexes: [] }));
        addRow(group, index);
        addRow(groupFor(group.heads, [head], () => ({ head, rowIndexes: [] })), index);
      }
    }
    if (!hasVerifiedFact) {
      unlinked.tickets.push(index);
      unlinked.lifecycle.push(index);
    }
    if (!hasVerifiedPr) unlinked.prs.push(index);
  }

  return {
    groupedViewsAdditive: false as const,
    tickets: [...tickets.values()].sort((a, b) => compare(a.project, b.project) || compare(a.ticket, b.ticket)),
    prs: [...prs.values()].sort((a, b) => compare(a.repo, b.repo) || a.number - b.number)
      .map(({ heads, ...group }): PrGroup => ({
        ...group,
        heads: [...heads.values()].sort((a, b) => compare(a.head, b.head)),
      })),
    lifecycle: [...lifecycle.values()].sort((a, b) => compare(a.role, b.role) || compare(a.stage, b.stage)),
    unlinked,
  };
}
