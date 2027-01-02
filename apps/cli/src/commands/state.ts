import { type Ctx, emitItem, itemArg } from "../ctx.ts";
import { UsageError } from "../errors.ts";
import { decisionOptsOf } from "../decisions.ts";
import { assertCloseAllowed, closeAndLand, type CloseAndLandResult } from "../close.ts";
import { print, warn, type Mode } from "../output.ts";
import { syncIssueState } from "../tracker-link.ts";
import { refsFor } from "../refs.ts";

import {
  checkoutRootOf,
  dropQueuedReadyNotes,
  ownCloseLine,
  renderLandReplyOutcome,
  renderSettleOutcome,
  renderStaleNoteOutcome,
  replyLandedToBuilders,
  servingSpinoffRows,
  settleT3ThreadsFor,
  retiredCloseLine,
  closeTargets,
  splitOwnRows,
  storeAgentRegistry,
  type ServingSpinoffRow,
  unjoinedSettleWarning,
  worktreeRepoOf,
} from "../t3/dispatch.ts";
import { landCommitFor, localMergedPrUrl, rowProjectOf } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import { storeTeamOf, teamHandoffTarget, type HandoffRoute } from "../team.ts";
import { unresolvedRefWarning } from "../../../../platform/cli-coord/src/spinoff-item.ts";
import {
  assertReopen,
  assertTransition,
  blockItem,
  moveItem,
  readyItem,
  reopenItem,
  repairItem,
  startItem,
  unblockItem,
} from "../workflow.ts";

export async function cmdStart(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("start requires an <id>");
  await startItem(ctx.store ?? ctx.db, id, decisionOptsOf(ctx));
  await emitItem(ctx, id);
}

export async function cmdReady(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("ready requires an <id>");
  await readyItem(ctx.store ?? ctx.db, id, decisionOptsOf(ctx));
  await emitItem(ctx, id);
}







async function emitWithIssue(ctx: Ctx, id: string, want: "closed" | "open", out: (text: string) => void = print): Promise<void> {
  const outcome = await syncIssueState(ctx.store ?? ctx.db, id, want, {
    skip: !!ctx.flags["no-github"],
    dryRun: !!ctx.flags["dry-run"],
  });
  out(renderIssueSync(id, outcome, want, ctx.mode, (await refsFor(ctx.store ?? ctx.db, [id])).get(id)));
  const drift = mirrorDriftWarning(id, outcome, want);
  if (drift) {
    warn(drift);
    ctx.exit = 1;
  }


  if (want === "closed") await settleTicketThreads(ctx, id);
}

/**
 * Settle every T3 thread this ticket's spinoff rows opened (1120), so a finished builder leaves T3's
 * active list when the ticket lands. T3's own 3-day auto-settle is the backstop; this is the door.
 *
 * BEST EFFORT AND LOUD ABOUT IT: the close has already happened in ob, and a settle is a
 * UI-organisation write on another system, so a failure is a WARNING that names the thread — never a
 * rollback of the close, and never silence. Nothing is asked of T3 when the ticket has no t3 rows (a
 * legacy row pays nothing here, not even a credential read). A close that found no row at all
 * says so too, when the ticket's record shows it was dispatched (1163).
 */
async function settleTicketThreads(ctx: Ctx, ticketRef: string): Promise<void> {
  const db = ctx.store ?? ctx.db;





  const serving: Awaited<ReturnType<typeof servingSpinoffRows>> = await servingSpinoffRows(db, ticketRef).catch(
    (err: Error) => {


      warn(`t3: ${ticketRef} closed, but its spinoff rows could not be read: ${err.message}`);
      return { rows: [], unresolved: [] };
    },
  );



  const { own, others, retired } = splitOwnRows(serving.rows, checkoutRootOf());
  for (const row of own) if (ctx.mode === "human") print(ownCloseLine(ticketRef, row));
  for (const row of retired) if (ctx.mode === "human") print(retiredCloseLine(ticketRef, row));
  const rows = serving.rows;
  await withdrawHeldReadyNotes(ctx, ticketRef, rows);




  for (const row of serving.unresolved) warn(unresolvedRefWarning(ticketRef, row));
  const targets = await closeTargets(others, ticketRef, warn, ctx.mode === "human" ? print : undefined);





  let replies: Awaited<ReturnType<typeof replyLandedToBuilders>> = [];
  try {
    replies = await replyLandedToBuilders(targets, ticketRef, {




      landShaFor: (row) => landCommitFor(worktreeRepoOf(row.worktree) ?? row.worktree, row.ticket_ref),
    });
  } catch (err) {
    warn(`t3: ${ticketRef} closed, but its builders were not told it landed: ${(err as Error).message}`);
  }
  for (const reply of replies) {
    const rendered = renderLandReplyOutcome(reply);
    if (rendered.warning) warn(rendered.line);
    else if (ctx.mode === "human") print(rendered.line);
  }
  let outcomes: Awaited<ReturnType<typeof settleT3ThreadsFor>> = [];
  try {
    outcomes = await settleT3ThreadsFor(targets, ticketRef);
  } catch (err) {
    warn(`t3: ${ticketRef} closed, but its T3 threads were not settled: ${(err as Error).message}`);
  }






  if (rows.length === 0 && serving.unresolved.length === 0) {
    try {
      const line = await unjoinedSettleWarning(ctx.store ?? ctx.db, ticketRef);
      if (line) warn(line);
    } catch (err) {


      warn(`t3: ${ticketRef} closed, but its spinoff rows could not be read: ${(err as Error).message}`);
    }
    return;
  }
  for (const o of outcomes) {
    const rendered = renderSettleOutcome(o);
    if (rendered.warning) warn(rendered.line);
    else if (ctx.mode === "human") print(rendered.line);
  }
}

/**
 * Withdraw the readying notes this land has made moot (1205), from the rows the close already read.
 *
 * BEST EFFORT AND NEVER SILENT ABOUT A FAILURE: the close stands whatever happens here. Only two outcomes
 * are printed (a withdrawal, and a failure) because the ordinary land finds an empty architect queue, and
 * `renderStaleNoteOutcome` returns nothing for that. `dropQueuedReadyNotes` itself never throws; this
 * wrapper only covers the setup it does (the setting read, the seam), which cannot be silent either.
 */
async function withdrawHeldReadyNotes(
  ctx: Ctx,
  ticketRef: string,
  rows: ServingSpinoffRow[],
): Promise<void> {
  if (rows.length === 0) return;
  try {
    const store = ctx.store ?? ctx.db;


    let route: Promise<HandoffRoute> | null = null;
    const outcomes = await dropQueuedReadyNotes({
      rows,
      registry: storeAgentRegistry(store),
      targetFor: (_repo, dispatch) =>
        dispatch.by
          ? teamHandoffTarget({ ticket: ticketRef, dispatch, projectOf: async () => null, teamOf: async () => null })
          : (route ??= teamHandoffTarget({
              ticket: ticketRef,
              projectOf: () => rowProjectOf(store, { ticket_ref: ticketRef, item_id: null }),
              teamOf: storeTeamOf(store),
            })),
    });
    for (const o of outcomes) {
      const rendered = renderStaleNoteOutcome(o);
      if (!rendered) continue;
      if (rendered.warning) warn(rendered.line);
      else if (ctx.mode === "human") print(rendered.line);
    }
  } catch (err) {
    warn(`t3: ${ticketRef} closed, but a queued readying note was not withdrawn: ${(err as Error).message}`);
  }
}

/**
 * The output of a landing verb and its GitHub mirror, from the outcome alone (353). Pure, and shared with
 * the API client so `ob close` reads the same on a laptop as it does on the API host.
 */
export function renderIssueSync(
  id: string,
  outcome: Awaited<ReturnType<typeof syncIssueState>>,
  want: "closed" | "open",
  mode: Mode,
  ref?: string | null,
): string {
  if (mode === "json") {
    return JSON.stringify({
      id,
      ref: ref ?? null,
      issue: outcome.link ? outcome.link.number : null,
      issue_url: outcome.link ? outcome.link.url : null,
      issue_state: outcome.change ? outcome.change.state : null,
      already: outcome.change ? outcome.change.already : null,
      skipped: outcome.skipped,
      error: outcome.error,
    });
  }

  const shown = ref ?? id;
  if (mode === "quiet") return shown;
  return outcome.link ? `${shown}\n  ${issueLine(outcome, want)}` : shown;
}

/** The stderr line a mirror drift earns, or null when the two trackers agree. Pure. */
export function mirrorDriftWarning(
  id: string,
  outcome: Awaited<ReturnType<typeof syncIssueState>>,
  want: "closed" | "open",
): string | null {
  if (!outcome.error) return null;
  return (
    `warning: ${id} is ${want === "closed" ? "closed" : "open"} locally but issue #${outcome.link?.number} was NOT ` +
    `${want === "closed" ? "closed" : "reopened"}: ${outcome.error}\n` +
    `the two trackers are now out of sync; retry 'ob ${want === "closed" ? "close" : "reopen"} ${id}' or fix the issue by hand`
  );
}

/** `--dry-run`: preview BOTH moves, write nothing. The transition was already validated by the caller. */
async function previewBoth(ctx: Ctx, id: string, want: "closed" | "open"): Promise<void> {
  const outcome = await syncIssueState(ctx.store ?? ctx.db, id, want, { skip: !!ctx.flags["no-github"], dryRun: true });
  print(renderIssuePreview(id, outcome, want, ctx.mode));
}

/** `--dry-run`'s preview of both moves, from the outcome alone (353). Pure, and shared with the client. */
function renderIssuePreview(
  id: string,
  outcome: Awaited<ReturnType<typeof syncIssueState>>,
  want: "closed" | "open",
  mode: Mode,
): string {
  const verb = want === "closed" ? "close" : "reopen";
  if (mode === "json") {
    return JSON.stringify({
      id,
      dry_run: true,
      would: verb,
      issue: outcome.link ? outcome.link.number : null,
      issue_url: outcome.link ? outcome.link.url : null,
      skipped: outcome.skipped,
    });
  }
  if (mode === "quiet") return id;
  const head = `${id}  would ${verb} ob ${id}  (--dry-run, nothing written)`;
  return outcome.link ? `${head}\n  ${issueLine(outcome, want)}` : head;
}

function issueLine(outcome: Awaited<ReturnType<typeof syncIssueState>>, want: "closed" | "open"): string {
  const link = outcome.link!;
  const verb = want === "closed" ? "closed" : "reopened";
  if (outcome.error) return `issue #${link.number} NOT ${verb} (${outcome.error})  ${link.url}`;
  switch (outcome.skipped) {
    case "flag":
      return `issue #${link.number} left alone (--no-github)  ${link.url}`;
    case "dry-run":
      return `would ${want === "closed" ? "close" : "reopen"} issue #${link.number}  ${link.url}  (--dry-run, nothing sent)`;
    case "foreign-repo":
      return `issue #${link.number} is on ${link.repo}, not the tracker repo, left alone  ${link.url}`;
    default:
      return outcome.change?.already
        ? `issue #${link.number} was already ${verb}  ${link.url}`
        : `${verb} issue #${link.number}  ${link.url}`;
  }
}

export async function cmdClose(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("close requires an <id>");
  if (ctx.flags["dry-run"]) {
    await assertTransition(ctx.store ?? ctx.db, id, "done");
    await assertCloseAllowed(ctx.store ?? ctx.db, id, ctx.flags["owner-yes"] === true);
    await previewBoth(ctx, id, "closed");
    return;
  }
  await closeLocally(ctx, id);
}

/**
 * The whole local close (OB-1928): `ob close`, `ob state <id> done` and `ob triage reject` all land here.
 * The validated close and the spinoff land (closeAndLand), then the GitHub mirror and the thread settle.
 */
/** `out` takes the close's stdout line (default: printed), for a command that folds it into its own output. */
export async function closeLocally(ctx: Ctx, id: string, out: (text: string) => void = print): Promise<void> {
  const store = ctx.store ?? ctx.db;
  const r = await closeAndLand(store, id, { ...decisionOptsOf(ctx), ownerYes: ctx.flags["owner-yes"] === true }, {}, localMergedPrUrl(store));
  await emitWithIssue(ctx, id, "closed", out);
  reportSpinoffsLanded(ctx, id, r);
}

/**
 * The close is the land (1589): the ticket's own building / handed-off rows read `landed` now, not after a
 * reconcile. Best effort and loud: the close stands whatever happens here.
 */
function reportSpinoffsLanded(ctx: Ctx, id: string, r: CloseAndLandResult): void {
  if (r.error) warn(`spinoff: ${id} closed, but its spinoff rows were not marked landed: ${r.error} (ob spinoff reconcile)`);
  if (r.landed.length > 0 && ctx.mode === "human") print(`marked landed: ${r.landed.join(", ")}`);

  if (r.ended.length > 0 && ctx.mode === "human") print(`spike closed (not a landing): ${r.ended.join(", ")}`);
}

export async function cmdReopen(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("reopen requires an <id>");
  if (ctx.flags["dry-run"]) {
    await assertReopen(ctx.store ?? ctx.db, id);
    await previewBoth(ctx, id, "open");
    return;
  }
  await reopenItem(ctx.store ?? ctx.db, id, decisionOptsOf(ctx));
  await emitWithIssue(ctx, id, "open");
}

export async function cmdBlock(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("block requires an <id>");

  const reason = ctx.flags.reason ?? ctx.flags.note;
  if (!reason) throw new UsageError("block requires --reason <r> (or --note <r>)");
  await blockItem(ctx.store ?? ctx.db, id, reason, ctx.flags.owner ?? null, decisionOptsOf(ctx, { note: ctx.flags.note ?? reason }));
  await emitItem(ctx, id);
}

export async function cmdUnblock(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  if (!id) throw new UsageError("unblock requires an <id>");
  await unblockItem(ctx.store ?? ctx.db, id, decisionOptsOf(ctx));
  await emitItem(ctx, id);
}

export async function cmdState(ctx: Ctx): Promise<void> {
  const id = await itemArg(ctx, ctx.args[0]);
  const to = ctx.args[1];
  if (!id || !to) throw new UsageError("state requires <id> <state>");

  if (ctx.flags.repair !== undefined) {
    const why = typeof ctx.flags.repair === "string" ? ctx.flags.repair.trim() : "";
    if (!why) throw new UsageError("--repair requires a reason: --repair '<why>'");
    if (to === "done" || to === "blocked") throw new UsageError("repair to open, then close or block");
    if (ctx.flags["dry-run"]) throw new UsageError("--repair does not take --dry-run");
    await repairItem(ctx.store ?? ctx.db, id, to, why, decisionOptsOf(ctx));
    await emitItem(ctx, id);
    return;
  }


  if (to === "done") {
    if (ctx.flags["dry-run"]) {
      await assertTransition(ctx.store ?? ctx.db, id, "done");
      await assertCloseAllowed(ctx.store ?? ctx.db, id, ctx.flags["owner-yes"] === true);
      await previewBoth(ctx, id, "closed");
      return;
    }
    await closeLocally(ctx, id);
    return;
  }

  const moved = await moveItem(ctx.store ?? ctx.db, id, to, {
    reason: ctx.flags.reason ?? null,
    owner: ctx.flags.owner ?? null,
    decision: decisionOptsOf(ctx),
  });

  if (moved === "reopened") {
    await emitWithIssue(ctx, id, "open");
    return;
  }
  await emitItem(ctx, id);
}
