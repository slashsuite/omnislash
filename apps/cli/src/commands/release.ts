import { showRelease } from "../release-show.ts";
import type { ReleaseShowResponse, PackageSnapshotsResponse, PackageSnapshotResponse, PackageComparisonResponse, RegisterFilter, RequestReleaseResponse, ReleaseRegisterResponse } from "../api/contract.ts";
import { listSnapshots, showSnapshot, compareSnapshot } from "../package-snapshot.ts";
import type { Ctx } from "../ctx.ts";
import { asStore } from "../db/store.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { requestRelease } from "../release-intake.ts";
import { RELEASE_STAGES, releaseRegister, showingLine } from "../releases.ts";

export async function runRelease(ctx: Pick<Ctx, "flags" | "args" | "mode">, load: {
  requestRelease(by: string, file: unknown): Promise<RequestReleaseResponse>;
  releases(query: RegisterFilter): Promise<ReleaseRegisterResponse>;
  showRelease(id: string): Promise<ReleaseShowResponse>;
  listSnapshots(id: string): Promise<PackageSnapshotsResponse>;
  showSnapshot(id: string): Promise<PackageSnapshotResponse>;
  compareSnapshot(id: string, keys: string[]): Promise<PackageComparisonResponse>;
}) {
  const [action, id, ...keys] = ctx.args;
  const render = (data: unknown, lines: string[]) => print(ctx.mode === "json" ? JSON.stringify(data, null, 2) : lines.join("\n"));
  if (action === "request") {
    const by = ctx.flags.by?.trim();
    if (!id || keys.length || !by) throw new UsageError("usage: ob release request <file.json> --by <email> [--json]");
    let file: unknown;
    try {
      file = await Bun.file(id).json();
    } catch (error) {
      throw new UsageError(`Cannot read ${id} as JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const result = await load.requestRelease(by, file);
    return render(result, [ctx.mode === "quiet" ? result.key : `${result.key}  ${result.releaseId}  ${result.path}`]);
  }
  if (action === "show") {
    if (!id || keys.length || !/^(PRJ|TEST)-\d+\/R[1-9]\d*$/.test(id))
      throw new UsageError("usage: ob release show <PRJ-n/Rn> [--json]");
    const row = await load.showRelease(id);
    return render(row, [
      `${row.id}  Stage ${row.stage} ${row.stageName}  ${row.state}`, ...row.notes,
      row.checks.length ? "Checks" : "No checks",
      ...row.checks.map(c => `  ${c.label}  ${c.status}${c.reason ? " — " + c.reason : ""}`),
      "Roles",
      ...Object.entries(row.roles).map(([role, holders]) => `  ${role}  ${holders.join(", ") || "no holder"}`),
      row.actions.length ? "Next actions" : "No next actions",
      ...row.actions.map(a => `  ${a.label} (${a.roles.join(", ")})${a.availability ? " — " + a.availability : ""}`),
    ]);
  }
  if (action === "snapshots" && id && !keys.length) {
    const rows = await load.listSnapshots(id);
    return render(rows, rows.map(r => ctx.mode === "quiet" ? r.id :
      `${r.id}  ${r.doc_ref ?? r.doc_item_id} v${r.doc_version}  ${r.item_count} items  ${r.frozen_by}  ${r.frozen_at}`));
  }
  if (action === "snapshot" && id && !keys.length) {
    const row = await load.showSnapshot(id);
    return render(row, [`${row.id}  ${row.doc_item_id} v${row.doc_version}  ${row.frozen_by}  ${row.frozen_at}`,
      ...row.items.map(i => `${i.key}  r${i.revision}  ${JSON.stringify(i.content)}`)]);
  }
  if (action === "compare" && id) {
    const rows = await load.compareSnapshot(id, keys);
    return render(rows, rows.map(r => `${r.key}  ${r.status}  ${r.frozen_revision ?? "-"} -> ${r.current_revision ?? "-"}`));
  }
  if (ctx.args.length !== 1 || ctx.args[0] !== "list") throw new UsageError("usage: ob release request <file.json> --by <email> | list | show <PRJ-n/Rn> | snapshots <release-id> | snapshot <snapshot-id> | compare <snapshot-id> [<key>...]");
  const { stage, status, limit } = ctx.flags;
  if (status === "") throw new UsageError("--status must be active, paused or closed");
  const result = await load.releases({
    stage: stage === undefined ? undefined : Number(stage),
    state: status,
    limit: limit === undefined ? undefined : Number(limit),
  });
  if (ctx.mode === "json") return print(JSON.stringify(result, null, 2));
  const { rows, total, counts: { initiatives, businesses, byState } } = result;
  if (ctx.mode === "quiet") return print(rows.map((r) => r.id).join("\n"));
  const lines = rows.map((r) => `${r.id}  ${r.stage} ${RELEASE_STAGES[r.stage]}  ${r.state}  ${r.business}`);
  lines.push(`${initiatives} initiatives, ${total} releases (${byState.active} active, ${byState.paused} paused, ${byState.closed} closed), ${businesses.count} businesses`);
  const showing = showingLine(rows.length, total);
  if (showing) lines.push(showing);
  print(lines.join("\n"));
}

export async function cmdRelease(ctx: Ctx) {
  const s = asStore(ctx.store ?? ctx.db);
  await runRelease(ctx, {
    requestRelease: (by, file) => requestRelease(s, by, file),
    releases: query => releaseRegister(s, query),
    showRelease: id => showRelease(s, id),
    listSnapshots: id => listSnapshots(s, id),
    showSnapshot: id => showSnapshot(s, id),
    compareSnapshot: (id, keys) => compareSnapshot(s, id, keys),
  });
}
