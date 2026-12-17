// One regular builder per repo, so two builders do not race the same files.
//
// A builder row holds `repo:<project id>` from its claim to its handoff. The key is the project of the row's item,
// never the row's repo path: a path names a checkout on one machine and a slug on another, while the project id is
// what a scoped token's grant names. The slot is taken at the claim, in the same transaction as the row's
// `ticket:` and `worktree:` leases, under the builder's id, and the builder's heartbeat keeps it alive. The handoff,
// a failed launch, reclaim, land and abandon free it. A dispatch that finds the slot held by another builder is
// refused before any row exists, naming the holder; `--parallel '<why>'` dispatches anyway, takes no slot, and puts
// the reason on the Decisions trail.
//
// Exempt, with no key and no refusal: a flake fix (it runs beside the repo's builder and has its own machine-wide
// slot), a spike (it writes no product code) and leg b of a model trial while leg a is live (leg a holds the slot for
// the pair, so the pair counts as one builder; when leg a fails to launch, leg b is the single build and takes it).
// A row whose item has no project takes no slot.

import type { Database } from "bun:sqlite";
import { and, eq } from "drizzle-orm";
import { AppError, UsageError } from "../../../apps/cli/src/errors.ts";
import { asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { getItem, getTags } from "../../../apps/cli/src/items.ts";
import { PRIORITY_FLAKE } from "../../../apps/cli/src/priority.ts";
import { decisionsForItem, recordDecision } from "../../../apps/cli/src/decisions.ts";
import { liveHold, repoSlotKey } from "./lease.ts";
import { flakeSlotRefFor } from "./spinoff-flake.ts";
import { isSpikeTagged } from "./spinoff-spike.ts";
import { isDemoTagged } from "./spinoff-demo.ts";
import { rowItemId, ticketItemIdFor } from "./spinoff-item.ts";

/** The trail's `from` and `to` for a `--parallel` override. */
const REPO_SLOT_FROM = "repo-slot";
const PARALLEL_TO = "parallel";

/** The slot an item's builder takes, or null for an item with no project, a flake fix, a spike or a demo. */
async function itemRepoSlotKey(db: Database | Store, itemId: string | null | undefined): Promise<string | null> {
  if (!itemId) return null;
  const item = await getItem(db, itemId);
  if (!item?.project_id || item.priority === PRIORITY_FLAKE) return null;
  const tags = await getTags(db, item.id);
  // A spike reads and a demo serves a pinned copy; neither builds, so neither takes the slot.
  if (isSpikeTagged(tags) || isDemoTagged(tags)) return null;
  return repoSlotKey(item.project_id);
}

/** What a held slot is reported as, at the dispatch and at the claim. Pure. */
function repoSlotHeldMessage(key: string, holder: string, ref: string | null): string {
  return `${key} held by ${holder}${ref ? ` for ${ref}` : ""}; one builder per repo by default`;
}

/** The holder and the ticket it builds, for a slot another builder holds. */
export async function describeRepoSlotHold(db: Database | Store, key: string, holder: string): Promise<string> {
  return repoSlotHeldMessage(key, holder, await flakeSlotRefFor(db, holder));
}

/** A blank `--parallel` is refused: the reason is the point of the override. Pure. */
function refuseEmptyParallel(why: string | undefined | null): void {
  if (why !== undefined && why !== null && why.trim() === "") {
    throw new UsageError("--parallel needs a reason: --parallel '<why>'");
  }
}

/**
 * Refuse a dispatch while another builder holds its project's slot. Thrown before the row is queued, so nothing
 * is left behind. `self` are the holders that count as this dispatch (its builder id, its branch, the
 * `--holder` it runs under): a hold of one of those is its own. Returns the slot the ticket's builder takes, or
 * null for a ticket that takes none (no project, a flake fix, a spike), so the caller records `--parallel` only
 * where it overrides something.
 */
export async function refuseHeldRepoSlot(
  db: Database | Store,
  ticketRef: string,
  self: string[],
  parallel: string | undefined | null,
): Promise<string | null> {
  refuseEmptyParallel(parallel);
  const key = await itemRepoSlotKey(db, await ticketItemIdFor(db, ticketRef));
  if (!key || parallel) return key;
  const hold = await liveHold(db, key);
  if (hold && !self.filter(Boolean).includes(hold.holder)) {
    throw new AppError(
      `not dispatched: ${await describeRepoSlotHold(db, key, hold.holder)}. Nothing was queued. ` +
        `By default, wait for handoff or dispatch with --parallel '<why>'. ` +
        `With scoped admission enabled, wait until the blocking row lands or fails. --parallel does not bypass admission. A held slot blocks launch even if the preview says 'scope: start'. ` +
        `Run 'ob spinoff overlap ${ticketRef} --explain-scope' for the scope verdict and reasons. Use 'ob lease release ${key} --force' ONLY if that holder is gone`,
    );
  }
  return key;
}

/** Record a `--parallel` override on the item's trail, bound to the row it lets build without the slot. */
export async function recordParallel(
  db: Database | Store,
  row: { id: number; ticket_ref: string; item_id?: string | null },
  why: string,
  actor?: string | null,
): Promise<void> {
  const itemId = row.item_id ?? (await ticketItemIdFor(db, row.ticket_ref));
  if (!itemId) return;
  await recordDecision(db, itemId, REPO_SLOT_FROM, PARALLEL_TO, { actor, note: why, spinoffRow: row.id });
}

/** Did a `--parallel` dispatch release one of these rows from the slot? Read off the trail, by row id. */
async function rowOverridesRepoSlot(db: Database | Store, itemId: string, rowIds: number[]): Promise<boolean> {
  const trail = await decisionsForItem(db, itemId);
  return trail.some((d) => d.from === REPO_SLOT_FROM && d.to === PARALLEL_TO && d.spinoff_row !== null && rowIds.includes(d.spinoff_row));
}

/** The ticket's leg a rows, live or not: leg a holds the slot for its pair, and a `--parallel` is bound to it. */
async function legARows(db: Database | Store, ticketRef: string): Promise<{ id: number; status: string }[]> {
  const s = asStore(db);
  return s.q
    .select({ id: s.t.spinoff.id, status: s.t.spinoff.status })
    .from(s.t.spinoff)
    .where(and(eq(s.t.spinoff.ticket_ref, ticketRef), eq(s.t.spinoff.trial_leg, "a")));
}

const LIVE = ["launching", "launched", "ready-for-gate"];

/** `repo:<project id>` when this row's builder takes the slot, else null: an extra key for the claim's one transaction. */
export async function repoSlotKeyFor(
  db: Database | Store,
  row: { id: number; ticket_ref: string; item_id?: string | null; trial_leg?: string | null },
  includeOverrides = false,
): Promise<string | null> {
  const legA = row.trial_leg === "b" ? await legARows(db, row.ticket_ref) : [];
  if (legA.some((a) => LIVE.includes(a.status))) return null;
  const itemId = await rowItemId(db, row);
  const key = await itemRepoSlotKey(db, itemId);
  if (!key || includeOverrides) return key;
  // A voided pair's leg b builds alone under the `--parallel` its own leg a was dispatched with: the newest leg a
  // queued before it, never an older pair's.
  const partner = legA.filter((a) => a.id < row.id).reduce<number | null>((max, a) => (max === null || a.id > max ? a.id : max), null);
  return (await rowOverridesRepoSlot(db, itemId!, partner === null ? [row.id] : [row.id, partner])) ? null : key;
}
