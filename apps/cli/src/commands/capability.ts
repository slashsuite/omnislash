import { HUMAN_ACTOR } from "../decisions.ts";
import type { Ctx } from "../ctx.ts";
import type { ApiClient } from "../api/client.ts";
import { checkKey, writeCapability, listCapabilities, showCapability, type CapabilityInput } from "../capabilities.ts";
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

export function cmdCapability(ctx: Ctx) {
  const db = ctx.store ?? ctx.db;
  return runCapability(ctx, {
    capabilities: () => listCapabilities(db),
    capability: (key) => showCapability(db, key),
    writeCapability: (action, key, input) => writeCapability(db, { by: HUMAN_ACTOR }, action, key, input),
  });
}

export async function runCapability(
  ctx: Pick<Ctx, "args" | "flags" | "mode">,
  io: Pick<ApiClient, "capabilities" | "capability" | "writeCapability">,
) {
  const [sub = "list", key, ...rest] = ctx.args;
  const f = ctx.flags;
  const json = ctx.mode === "json";
  const editing = sub === "add" || sub === "set";
  const read = sub === "list" || sub === "show";
  const flags = {
    name: sub === "set",
    state: editing,
    provider: editing,
    "provider-kind": editing,
    initiative: sub === "need" || sub === "confirm" || sub === "propose",
    release: sub === "need" || sub === "confirm",
    stage: sub === "confirm",
    by: !read,
    on: !read,
  };
  for (const flag of Object.keys(flags) as (keyof typeof flags)[]) {
    if (!flags[flag] && f[flag] !== undefined) throw new UsageError(`capability ${sub} does not accept --${flag}`);
  }
  if (read && (sub === "list" ? key !== undefined : rest.length > 0))
    throw new UsageError(`Unexpected arguments for capability ${sub}`);
  if (sub === "list") {
    const rows = await io.capabilities();
    print(json ? JSON.stringify(rows) : [...rows.map(render), `${rows.length} capabilities`].join("\n"));
    return;
  }
  if (!key) throw new UsageError("capability key required");
  if (sub === "show") {
    checkKey(key);
    const row = await io.capability(key);
    print(json ? JSON.stringify(row) : render(row));
    return;
  }
  if (sub !== "add" && sub !== "set" && sub !== "confirm" && sub !== "need" && sub !== "propose")
    throw new UsageError("Expected capability add, set, list, show, need, confirm or propose");
  if (sub !== "add" && rest.length)
    throw new UsageError(sub === "set" ? "Use --name to rename a capability" : "Unexpected capability arguments");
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
  const row = await io.writeCapability(action, key, input);
  print(json ? JSON.stringify(row) : key);
}
