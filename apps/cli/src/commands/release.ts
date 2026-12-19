import type { RegisterFilter, ReleaseRegisterResponse } from "../api/contract.ts";
import type { Ctx } from "../ctx.ts";
import { asStore } from "../db/store.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { RELEASE_STAGES, releaseRegister, showingLine } from "../releases.ts";

export async function runRelease(ctx: Pick<Ctx, "flags" | "args" | "mode">, load: (query: RegisterFilter) => Promise<ReleaseRegisterResponse>) {
  if (ctx.args.length !== 1 || ctx.args[0] !== "list") throw new UsageError("usage: ob release list");
  const { stage, status, limit } = ctx.flags;
  if (status === "") throw new UsageError("--status must be active, paused or closed");
  const result = await load({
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
  await runRelease(ctx, (query) => releaseRegister(asStore(ctx.store ?? ctx.db), query));
}
