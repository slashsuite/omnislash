import type { Database } from "bun:sqlite";
import type { DecisionOpts } from "./decisions.ts";
import type { Store } from "./db/store.ts";
import { closeItem } from "./workflow.ts";
import { getItem, getTags } from "./items.ts";
import { withdrawHandoffs } from "./inbox.ts";
import { warn } from "./output.ts";
import { landClosedItemSpinoffs, liveDemoRowForItem, type RowLand, type SpinoffRow } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { demoCloseRefusal } from "../../../platform/cli-coord/src/spinoff-demo.ts";
import { spikeHeldForOwner, spikeOwnerReviewRefusal } from "../../../platform/cli-coord/src/spinoff-spike.ts";
import { AppError } from "./errors.ts";

export type CloseAndLandResult = Awaited<ReturnType<typeof landClosedItemSpinoffs>>;

/**
 * Refuse a close the item's spinoffs forbid, changing nothing: a running demo (ended by `ob spinoff demo-done`),
 * or a spike that waits on the owner's review (tagged `needs-owner`). `closeAndLand` and the dry-run previews
 * both call it, so `ob close --dry-run` shows the same refusal.
 */
export async function assertCloseAllowed(db: Database | Store, id: string): Promise<void> {
  const demo = await liveDemoRowForItem(db, id);
  if (demo) throw new AppError(demoCloseRefusal(demo.ticket_ref, demo));
  const item = await getItem(db, id);
  if (item && spikeHeldForOwner(await getTags(db, item.id))) throw new AppError(spikeOwnerReviewRefusal(item.ref ?? item.id));
}

/**
 * The one close door for the store-side side effects (OB-1928): the validated close (which also clears the
 * triage flag), then the item's own spinoff rows marked landed (1589). Best effort on the land half: the
 * close stands whatever happens there, and a failure comes back in the result's `error`. `ob close`,
 * `ob state <id> done`, `ob triage reject` and the API's close and triage reject all come through here.
 * The GitHub mirror stays with each caller, since only the caller knows how to report it.
 */
export async function closeAndLand(
  db: Database | Store,
  id: string,
  decision: DecisionOpts = {},
  /** OB-1993, OS-163: the tokens and merged PR the client read on its own machine, by spinoff row id; recorded instead of a read here. */
  landById: Record<number, RowLand> = {},
  /** OS-163: the merged PR of a row absent from `landById`; none is read unless the caller passes a reader (`localMergedPrUrl`). */
  prUrlHere?: (row: SpinoffRow) => Promise<string | null>,
): Promise<CloseAndLandResult> {
  await assertCloseAllowed(db, id);
  await closeItem(db, id, decision);
  const result = await landClosedItemSpinoffs(db, id, decision, landById, prUrlHere);
  // The ticket's unread handoffs in any role's inbox are moot now. Best effort: the close stands whatever happens.
  try {
    const item = await getItem(db, id);
    await withdrawHandoffs(db, [id, item?.id ?? "", item?.ref ?? "", ...result.landed, ...result.ended]);
  } catch (err) {
    warn(`inbox: ${id} closed, but its unread handoffs were not withdrawn: ${(err as Error).message}`);
  }
  return result;
}
