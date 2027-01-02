









import type { Store } from "../../../../apps/cli/src/db/store.ts";
import { itemsStamp, tagsForItems } from "../../../../apps/cli/src/items.ts";
import { effectivePriority, priorityName, RANK_ORDER } from "../../../../apps/cli/src/priority.ts";
import { compareWithinBand, nextWorklist } from "../../../../apps/cli/src/worklist.ts";
import { resolveScope, type GroupProject, type ProjectGroup } from "./groups.ts";

export interface QueueRow {
  id: string;
  ref: string | null;
  title: string;
  status: string;
  /** The effective priority, the band it sits in. */
  priority: number;
  tags: string[];
  /** Ranked into Today (`ob today`): `ob next` lists it first, the page marks it in its band. */
  today: boolean;
  /** OS-185: the project it is in, named on the row when the page shows a whole group. */
  project: GroupProject;
}

export interface QueueBand {
  /** The priority integer (priority.ts). */
  priority: number;
  /** Its name, also the SortableSection id. */
  name: string;
  items: QueueRow[];
}

export interface QueueView {
  /** OS-185: the group shown, every group to pick from, and the project drilled into (null: the whole group). */
  group: ProjectGroup;
  groups: ProjectGroup[];
  project: GroupProject | null;
  /** Every band, best first, an empty one included (it takes a drop). */
  bands: QueueBand[];
  /** The store's itemsStamp at this read, the baseline the page compares the live snapshot's against. */
  itemsStamp: string;
}

/**
 * A group's queue, its projects' open items merged band by band, or one project's when `project` names
 * one. `groups.ts` resolveScope picks the group: the named team, else All teams. A band's
 * order across projects is ob next's own (kind, then each project's queue rank, then recency).
 */
export async function queueView(store: Store, ask: { team?: string | undefined; project?: string | undefined } = {}): Promise<QueueView> {
  const scope = await resolveScope(store, ask);
  const projectOf = new Map(scope.group.projects.map((p) => [p.id, p]));
  const { items, focusProject, raises } = await nextWorklist(store, scope.project ? { project: scope.project.id } : { allowedProjects: new Set(scope.projectIds) });
  const stamp = await itemsStamp(store);
  const tags = await tagsForItems(store, items.map((i) => i.id));
  const bands: QueueBand[] = RANK_ORDER.map((priority) => ({ priority, name: priorityName(priority), items: [] }));
  const byPriority = new Map(bands.map((b) => [b.priority, b]));
  for (const item of [...items].sort(compareWithinBand)) {
    const priority = effectivePriority({ priority: item.priority, projectId: item.project_id, focusProject, raised: raises.get(item.id)?.priority });
    byPriority.get(priority)?.items.push({
      id: item.id,
      ref: item.ref,
      title: item.title,
      status: item.status,
      priority,
      tags: tags.get(item.id) ?? [],
      today: item.today_rank !== null,
      project: projectOf.get(item.project_id!)!,
    });
  }
  return { group: scope.group, groups: scope.groups, project: scope.project, bands, itemsStamp: stamp };
}
