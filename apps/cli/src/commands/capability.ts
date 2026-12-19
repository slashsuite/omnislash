import type { Ctx } from "../ctx.ts";
import type { ApiCtx } from "../api/client-handlers.ts";
import { checkKey, capabilityWrites, listCapabilities, showCapability, type CapabilityInput } from "../capabilities.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { localToday } from "../overnight.ts";

type Summary = Awaited<ReturnType<typeof listCapabilities>>[number];
function render(c: Summary & { needs?: Summary["confirmed_needs"] }) {
  const lines = [`${c.key} · ${c.name} · ${c.state} · ${c.provider_kind} ${c.provider ?? ""}`.trim()];
  if (c.provider_proposal_due) lines.push("  provider proposal due");
  if (c.proposal_initiative) lines.push(`  proposed ${c.proposal_initiative} by ${c.proposal_by} on ${c.proposal_on}`);
  const needs = c.needs ?? c.confirmed_needs;
  for (const n of needs)
    lines.push(`  ${n.initiative} ${n.release} · ${n.confirmed_on ? "confirmed " + n.confirmed_on : "unconfirmed"}`);
  return lines.join("\n");
}

export async function cmdCapability(ctx: Ctx | ApiCtx) {
  const [sub = "list", key, ...rest] = ctx.args;
  const f = ctx.flags;
  const json = ctx.mode === "json";
  if (sub === "list") {
    const rows = "client" in ctx ? await ctx.client.capabilities() : await listCapabilities(ctx.store ?? ctx.db);
    print(json ? JSON.stringify(rows) : [...rows.map(render), `${rows.length} capabilities`].join("\n"));
    return;
  }
  if (!key) throw new UsageError("capability key required");
  checkKey(key);
  if (sub === "show") {
    const row = "client" in ctx ? await ctx.client.capability(key) : await showCapability(ctx.store ?? ctx.db, key);
    print(json ? JSON.stringify(row) : render(row));
    return;
  }
  if (sub !== "add" && sub !== "set" && sub !== "confirm" && sub !== "need" && sub !== "propose")
    throw new UsageError("Expected capability add, set, list, show, need, confirm or propose");
  if (!f.by) throw new UsageError("--by required");
  if (f.on && f.on.length > 1) throw new UsageError("Supply one --on day");
  const input: CapabilityInput = {
    by: f.by,
    on: f.on?.[0] ?? localToday(),
    name: sub === "add" ? rest.join(" ") : f.name,
    provider_kind: f["provider-kind"],
    provider: f.provider,
    state: f.state,
    initiative: f.initiative,
    release: f.release,
    stage: f.stage,
  };
  const action = sub === "need" ? "needs" : sub;
  const row =
    "client" in ctx
      ? await ctx.client.writeCapability(action, key, input)
      : await capabilityWrites[action](ctx.store ?? ctx.db, key, input);
  print(json ? JSON.stringify(row) : key);
}
