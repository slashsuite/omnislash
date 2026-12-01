import type { ItemRow } from "./items.ts";
import { effectivePriority, priorityName } from "./priority.ts";
import type { Raises } from "./dep-priority.ts";

export type Mode = "human" | "json" | "table" | "quiet";

export function modeFromFlags(flags: { json?: boolean; table?: boolean; quiet?: boolean }): Mode {
  if (flags.quiet) return "quiet";
  if (flags.json) return "json";
  if (flags.table) return "table";
  return "human";
}

export interface ItemView {
  id: string;
  /** 1949: `PS-12`, what ob prints for the item; null for an item in a project with no key. */
  ref: string | null;
  type: string;
  title: string;
  status: string;
  priority: string | null;
  effective_priority: string;
  today_rank: number | null;
  queue_rank: number | null;
  project: string | null;
  kind: string | null;
  block_reason: string | null;
  block_owner: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  /** OS-216: the open ticket this one blocks whose priority raised its effective priority (absent when not raised). */
  raised_by?: string;
  /** OS-216: the item's tags (`ob list --json`). */
  tags?: string[];
}

export function itemView(item: ItemRow, focusProject: string | null, raises: Raises): ItemView {
  const raise = raises?.get(item.id);
  const eff = effectivePriority({
    priority: item.priority,
    projectId: item.project_id,
    focusProject,
    raised: raise?.priority,
  });
  // OS-216: name the dependent only when the raise is what set the effective priority.
  const raisedBy = raise && raise.priority === eff && eff !== effectivePriority({ priority: item.priority, projectId: item.project_id, focusProject })
    ? (raise.viaRef ?? raise.via)
    : null;
  return {
    id: item.id,
    ref: item.ref ?? null,
    type: item.type,
    title: item.title,
    status: item.status,
    priority: item.priority !== null ? priorityName(item.priority) : null,
    effective_priority: priorityName(eff),
    today_rank: item.today_rank,
    queue_rank: item.queue_rank,
    project: item.project_id,
    kind: item.project_kind,
    block_reason: item.block_reason,
    block_owner: item.block_owner,
    created_at: item.created_at,
    updated_at: item.updated_at,
    closed_at: item.closed_at,
    ...(raisedBy ? { raised_by: raisedBy } : {}),
  };
}

/** The `priority:` value `ob show` prints: explicit or derived, and (OS-216) the dependent that raised it. */
export function priorityLabel(v: Pick<ItemView, "priority" | "effective_priority" | "raised_by">): string {
  if (v.raised_by) return `${v.effective_priority} (raised from ${v.priority ?? "derived"}: blocks ${v.raised_by})`;
  return `${v.effective_priority}${v.priority ? " (explicit)" : " (derived)"}`;
}

function line(v: ItemView): string {
  const prio = v.effective_priority.padEnd(6);
  const status = v.status.padEnd(11);
  const proj = v.project ? `  ·${v.project}` : "";
  return `${v.ref ?? v.id}\t${prio}\t${status}\t${v.title}${proj}`;
}

export function renderItems(views: ItemView[], mode: Mode): string {
  if (mode === "quiet") return views.map((v) => v.ref ?? v.id).join("\n");
  if (mode === "json") return JSON.stringify(views, null, 2);
  if (mode === "table") return renderTable(views);
  return views.map(line).join("\n");
}

/** An item and the server it came from. */
export type LabelledItem = ItemView & { server: string };

/**
 * `renderItems` over items from several servers, each carrying its `server`. Human lines and table rows start
 * with the server's name (a `SERVER` column, its widths taken over every row); JSON keeps `server` on each
 * item; quiet prints the refs alone.
 */
export function renderLabelledItems(views: LabelledItem[], mode: Mode): string {
  if (mode === "quiet" || mode === "json") return renderItems(views, mode);
  if (mode === "human") return views.map((v) => `${v.server}\t${line(v)}`).join("\n");
  const width = Math.max("SERVER".length, ...views.map((v) => v.server.length));
  const [head, ...rows] = renderTable(views).split("\n");
  return [`${"SERVER".padEnd(width)}  ${head}`, ...rows.map((r, i) => `${views[i]!.server.padEnd(width)}  ${r}`)].join("\n");
}

function renderTable(views: ItemView[]): string {
  const headers = ["ID", "PRIO", "STATUS", "TITLE", "PROJECT"];
  const rows = views.map((v) => [
    v.ref ?? v.id,
    v.effective_priority,
    v.status,
    v.title,
    v.project ?? "",
  ]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i]!.length), 0),
  );
  const fmt = (cols: string[]) => cols.map((c, i) => c.padEnd(widths[i]!)).join("  ");
  return [fmt(headers), ...rows.map(fmt)].join("\n");
}

// Every byte of machine-readable stdout goes through print(), so counting here is what lets run() hold
// the "--json is never both silent and successful" guarantee in ONE place (149).
let stdoutBytes = 0;

export function print(text: string): void {
  if (text.length === 0) return;
  stdoutBytes += text.length;
  console.log(text);
}

/** stdout verbatim (no trailing newline added), for the few payloads a caller consumes raw. */
export function printRaw(text: string): void {
  if (text.length === 0) return;
  stdoutBytes += text.length;
  // Bun's process.stdout.write to a pipe is asynchronous (unlike console.log, which blocks), so the entry
  // point must wait for it before `process.exit`, or the tail of a large value is dropped (OB-1829).
  pendingWrites.push(new Promise<void>((resolve) => process.stdout.write(text, () => resolve())));
}

const pendingWrites: Promise<void>[] = [];

/** Resolves once every printRaw() write has been handed to the OS (or failed: a reader that closed early
 *  leaves nothing to wait for). The entry point awaits this before `process.exit`. */
export async function flushStdout(): Promise<void> {
  await Promise.all(pendingWrites.splice(0));
}

/** Bytes print()ed to stdout so far this process. */
export function printedBytes(): number {
  return stdoutBytes;
}

/** Test-only: reset the counter between in-process run() invocations. */
export function resetPrintedBytes(): void {
  stdoutBytes = 0;
}

/** Non-fatal notice to stderr (keeps stdout clean for machine-readable output). */
export function warn(text: string): void {
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

/** Echo the id a write touched. With an item's `ref` (1949) the human and quiet forms print the ref and
 *  `--json` carries both. */
export function emitId(ctx: { mode: Mode }, id: string, ref?: string | null): void {
  if (ctx.mode === "json") print(JSON.stringify(ref ? { id, ref } : { id }));
  else print(ref ?? id);
}
