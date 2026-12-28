import { isRequestRef } from "../request-ref.ts";
import type { ReleaseShowResponse, RequestReleaseResponse } from "../api/contract.ts";
import type { Ctx } from "../ctx.ts";
import { asStore } from "../db/store.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { requestRelease } from "../release-intake.ts";
import { showRelease } from "../release-show.ts";

export async function runProjectIntake(ctx: Pick<Ctx, "flags" | "args" | "mode">, load: {
  requestRelease(by: string, file: unknown): Promise<RequestReleaseResponse>;
  showRelease(id: string): Promise<ReleaseShowResponse>;
}) {
  const [action, id, ...keys] = ctx.args;
  const render = (data: unknown, lines: string[]) => print(ctx.mode === "json" ? JSON.stringify(data, null, 2) : lines.join("\n"));
  if (action === "create") {
    const by = ctx.flags.by?.trim();
    if (!id || keys.length || !by) throw new UsageError("usage: ob project create <file.json> --by <email> [--json]");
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
    if (!isRequestRef(id) || keys.length)
      throw new UsageError("usage: ob project show <PRJ-n[/Rn]> [--json]");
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
}

export async function cmdProjectIntake(ctx: Ctx) {
  const s = asStore(ctx.store ?? ctx.db);
  await runProjectIntake(ctx, {
    requestRelease: (by, file) => requestRelease(s, by, file),
    showRelease: id => showRelease(s, id),
  });
}
