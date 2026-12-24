import type { Database } from "bun:sqlite";
import { recordDecision, type DecisionOpts } from "./decisions.ts";
import { asStore, type Store } from "./db/store.ts";
import { closeItem } from "./workflow.ts";
import { getItem, getTags, removeTags } from "./items.ts";
import { withdrawHandoffs } from "./inbox.ts";
import { warn } from "./output.ts";
import { landClosedItemSpinoffs, liveDemoRowForItem, type RowLand, type SpinoffRow } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { demoCloseRefusal } from "../../../platform/cli-coord/src/spinoff-demo.ts";
import { FOR_OWNER_TAG, NEEDS_OWNER_TAG, isSpikeTagged, spikeOwnerReviewRefusal } from "../../../platform/cli-coord/src/spinoff-spike.ts";
import { AppError } from "./errors.ts";

export type CloseAndLandResult = Awaited<ReturnType<typeof landClosedItemSpinoffs>>;

type CloseDecision = DecisionOpts & { ownerYes?: boolean | "dashboard" | undefined };

/** Shared by previews and writes. Return the spike ID only for a new close. */
export async function assertCloseAllowed(db: Database | Store, id: string, ownerYes?: CloseDecision["ownerYes"]): Promise<string | null> {
  const demo = await liveDemoRowForItem(db, id);
  if (demo) throw new AppError(demoCloseRefusal(demo.ticket_ref, demo));
  const item = await getItem(db, id);
  if (!item || item.status === "done" || !isSpikeTagged(await getTags(db, item.id))) return null;
  if (!ownerYes) throw new AppError(spikeOwnerReviewRefusal(item.ref ?? item.id));
  return item.id;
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
  decision: CloseDecision = {},
  /** OB-1993, OS-163: the tokens and merged PR the client read on its own machine, by spinoff row id; recorded instead of a read here. */
  landById: Record<number, RowLand> = {},
  /** OS-163: the merged PR of a row absent from `landById`; none is read unless the caller passes a reader (`localMergedPrUrl`). */
  prUrlHere?: (row: SpinoffRow) => Promise<string | null>,
): Promise<CloseAndLandResult> {
  await asStore(db).txn("close item", async (tx) => {
    const spike = await assertCloseAllowed(tx, id, decision.ownerYes);
    await closeItem(tx, id, decision);
    if (spike) {
      await removeTags(tx, spike, [FOR_OWNER_TAG, NEEDS_OWNER_TAG]);
      const source = decision.ownerYes === "dashboard" ? "dashboard" : "--owner-yes";
      await recordDecision(tx, spike, "done", "done", { actor: decision.actor, note: `the owner's close was given (${source})` });
    }
  });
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
