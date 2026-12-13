// `ob flake`: machine holds for flake work. The subcommands, the flags and every printed line live HERE, once; the
// local command and the API client differ only in the backend they pass (the store, or HTTP). The rules are
// `../flake-hold.ts`.
import { hostname, userInfo } from "node:os";
import type { Ctx } from "../ctx.ts";
import { UsageError } from "../errors.ts";
import { liftFlakeHold, listFlakeHolds, setFlakeHold, type FlakeHold, type FlakeHoldInput, type FlakeLiftResult } from "../flake-hold.ts";
import { print, type Mode } from "../output.ts";

export interface FlakeBackend {
  holds(): Promise<FlakeHold[]>;
  hold(input: FlakeHoldInput): Promise<FlakeHold>;
  lift(machine: string): Promise<FlakeLiftResult>;
}

export interface FlakeCtx {
  args: string[];
  flags: Record<string, unknown>;
  mode: Mode;
}

const SUBCOMMANDS = "hold|lift|holds";

function holdLine(h: FlakeHold): string {
  const also = h.aliases.length > 0 ? ` (also ${h.aliases.join(", ")})` : "";
  return `${h.machine}${also}: ${h.reason} (held by ${h.set_by} at ${h.set_at})`;
}

/** Who set a hold: the user and machine that ran the command. */
function setter(): string {
  let user = "unknown";
  try {
    user = userInfo().username;
  } catch {
    // A user with no passwd entry still sets the hold.
  }
  return `${user}@${hostname()}`;
}

function aliasesOf(ctx: FlakeCtx): string[] {
  const v = ctx.flags.alias;
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).filter((a): a is string => typeof a === "string");
}

export async function runFlake(ctx: FlakeCtx, be: FlakeBackend): Promise<void> {
  const sub = ctx.args[0];
  if (sub === "holds" || sub === undefined) {
    if (ctx.args.length > 1) throw new UsageError(`flake holds takes no arguments, got '${ctx.args.slice(1).join(" ")}'`);
    const holds = await be.holds();
    if (ctx.mode === "json") print(JSON.stringify({ holds }, null, 2));
    else if (ctx.mode === "quiet") print(holds.map((h) => h.machine).join("\n"));
    else print(holds.length === 0 ? "No machine is held for flake work." : holds.map(holdLine).join("\n"));
    return;
  }

  if (sub === "hold") {
    const machine = ctx.args[1];
    if (!machine || ctx.args.length > 2) throw new UsageError("usage: ob flake hold <machine> --reason '<rule>' [--alias <name-or-address>]...");
    const reason = typeof ctx.flags.reason === "string" ? ctx.flags.reason : "";
    const hold = await be.hold({ machine, aliases: aliasesOf(ctx), reason, by: setter() });
    if (ctx.mode === "json") print(JSON.stringify({ hold }, null, 2));
    else if (ctx.mode === "quiet") print(hold.machine);
    else print(`Flake work is held on ${holdLine(hold)}. Lift it with 'ob flake lift ${hold.machine}'.`);
    return;
  }

  if (sub === "lift") {
    const machine = ctx.args[1];
    if (!machine || ctx.args.length > 2) throw new UsageError("usage: ob flake lift <machine>");
    const r = await be.lift(machine);
    if (ctx.mode === "json") print(JSON.stringify(r, null, 2));
    else if (ctx.mode === "quiet") print(r.lifted ? "lifted" : "not held");
    else print(r.lifted && r.hold_was ? `Flake hold on ${r.hold_was.machine} lifted.` : `${machine} is not held for flake work.`);
    return;
  }

  throw new UsageError(`unknown flake subcommand '${sub}' (${SUBCOMMANDS})`);
}

/** The backend over a store this process opened. */
export function storeFlakeBackend(store: NonNullable<Ctx["store"]> | Ctx["db"]): FlakeBackend {
  return {
    holds: () => listFlakeHolds(store),
    hold: (input) => setFlakeHold(store, input),
    lift: (machine) => liftFlakeHold(store, machine),
  };
}

export async function cmdFlake(ctx: Ctx): Promise<void> {
  await runFlake({ args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode }, storeFlakeBackend(ctx.store ?? ctx.db));
}
