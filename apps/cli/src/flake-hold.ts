// Flake holds: a machine where no flake work may run until the owner lifts the hold. A hold is a `flake_hold` row
// in the shared store (served as `GET /flake/holds` to API clients), so a hold set on one machine holds a dispatch,
// a claim and a `flake:slot` take on every machine.
//
// Everything that reads or writes the rows, and the one refusal line, goes through this module, so the local
// command, the API handlers and the refusal sites cannot disagree about what "held" means.
import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { asc, eq } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { teamAllowsMachine } from "./team.ts";
import { defineSeam } from "./test-seams.ts";
import { SPINOFF_SUBCOMMANDS } from "./remote.ts";

/** The one machine-wide flake fix slot, the lease key a held machine may not take. */
export const FLAKE_SLOT_KEY = "flake:slot";

type Db = Database | Store;

export interface FlakeHold {
  machine: string;
  /** The other names and addresses the machine is reached by. */
  aliases: string[];
  reason: string;
  set_by: string;
  set_at: string;
}

export interface FlakeHoldInput {
  machine: string;
  aliases: readonly string[];
  reason: string;
  by: string;
}

export interface FlakeLiftResult {
  lifted: boolean;
  hold_was: FlakeHold | null;
}

type HoldRow = { machine: string; aliases: string; reason: string; set_by: string; set_at: string };

function asHold(row: HoldRow): FlakeHold {
  return { machine: row.machine, aliases: row.aliases.split(",").filter((a) => a !== ""), reason: row.reason, set_by: row.set_by, set_at: row.set_at };
}

const hostSeam = defineSeam<() => string>("cli/flake-hold.thisHost", () => hostname());

/** This machine's name, as a hold is matched against it. A seam, so a test names a made-up machine. */
export function thisHost(): string {
  return hostSeam.get()();
}

/** Test seam: make `thisHost()` return `host`. Returns the restore. */
export function __setThisHost(host: string): () => void {
  return hostSeam.set(() => host);
}

/** Every hold, by machine name. Writes nothing. */
export async function listFlakeHolds(db: Db): Promise<FlakeHold[]> {
  const s = asStore(db);
  const rows = (await s.q.select().from(s.t.flakeHold).orderBy(asc(s.t.flakeHold.machine))) as HoldRow[];
  return rows.map(asHold);
}

/** The hold `host` falls under, or null. A host matches a hold by its machine name or any alias, with the team-machine matcher. Pure. */
export function flakeHoldFor(holds: readonly FlakeHold[], host: string): FlakeHold | null {
  if (host.trim() === "") return null;
  return holds.find((h) => teamAllowsMachine([h.machine, ...h.aliases], host)) ?? null;
}

/** The refusal for work on a held machine. One line, the same at every site. Pure. */
export function flakeHoldRefusal(hold: FlakeHold): string {
  return `not dispatched: flake work is held on ${hold.machine}: ${hold.reason}. Nothing was queued. The owner lifts it with 'ob flake lift ${hold.machine}'`;
}

/** Throw the refusal when `host` is held. A null or empty host (the API caller did not say) checks nothing. */
export async function refuseFlakeHeldHost(db: Db, host: string | null | undefined): Promise<void> {
  if (!host) return;
  const hold = flakeHoldFor(await listFlakeHolds(db), host);
  if (hold) throw new AppError(flakeHoldRefusal(hold));
}

/** The launch prompt's line for each hold. Pure. */
export function flakeHoldSentences(holds: readonly FlakeHold[]): string[] {
  return holds.map((h) => {
    const also = h.aliases.length > 0 ? ` (also ${h.aliases.join(", ")})` : "";
    return `Flake work is held on ${h.machine}${also}: ${h.reason}. Do not run, loop or load anything on it, by ssh or otherwise.`;
  });
}

/**
 * Hold a machine, or replace the hold that is on it. The machine and the aliases are kept as given; a name that is
 * a second name of the same machine (it matches by the team-machine matcher) replaces that hold, so one machine
 * never carries two.
 */
export async function setFlakeHold(db: Db, input: FlakeHoldInput, now: Date = new Date()): Promise<FlakeHold> {
  const machine = input.machine.trim();
  const reason = input.reason.trim();
  if (machine === "") throw new UsageError("flake hold needs the machine: ob flake hold <machine> --reason '<rule>'");
  if (reason === "") throw new UsageError("flake hold needs the rule: ob flake hold <machine> --reason '<rule>'");
  const aliases = [...new Set(input.aliases.map((a) => a.trim()).filter((a) => a !== ""))];
  for (const a of aliases) if (a.includes(",")) throw new UsageError(`a flake hold alias cannot hold a comma, got '${a}'`);
  const s = asStore(db);
  return s.txn("hold the machine for flake work", async (tx) => {
    const t = asStore(tx);
    const same = (await listFlakeHolds(t)).filter((h) => teamAllowsMachine([h.machine, ...h.aliases], machine));
    for (const h of same) await t.q.delete(t.t.flakeHold).where(eqMachine(t, h.machine));
    const row: HoldRow = { machine, aliases: aliases.join(","), reason, set_by: input.by, set_at: now.toISOString() };
    await t.q.insert(t.t.flakeHold).values(row);
    return asHold(row);
  });
}

/** Lift the hold on `machine` (matched by its machine name or an alias). Lifting a machine with no hold is not an error. */
export async function liftFlakeHold(db: Db, machine: string): Promise<FlakeLiftResult> {
  if (machine.trim() === "") throw new UsageError("flake lift needs the machine: ob flake lift <machine>");
  const s = asStore(db);
  return s.txn("lift the flake hold", async (tx) => {
    const t = asStore(tx);
    const hold = (await listFlakeHolds(t)).find((h) => teamAllowsMachine([h.machine, ...h.aliases], machine)) ?? null;
    if (hold) await t.q.delete(t.t.flakeHold).where(eqMachine(t, hold.machine));
    return { lifted: hold !== null, hold_was: hold };
  });
}

function eqMachine(s: Store, machine: string) {
  return eq(s.t.flakeHold.machine, machine);
}

/** The `spinoff` verbs that launch a builder, or launch one again, and so check the launching machine's hold. */
const HOST_CHECKED_SPINOFF = new Set(["queue", "claim", "sendback", "resume", "reopen"]);

/**
 * A `spinoff` argv sent whole to the server over ssh, with `--host <this machine>` added when the verb checks the
 * flake hold: the builder launches here, so the server checks this machine, not itself. Any other argv is unchanged.
 */
export function withLaunchHost(command: string, args: readonly string[], argv: readonly string[]): string[] {
  const sub = args[0];
  const checked = command === "spinoff" && sub !== undefined && (HOST_CHECKED_SPINOFF.has(sub) || !SPINOFF_SUBCOMMANDS.has(sub));
  if (!checked || argv.some((a) => a === "--host" || a.startsWith("--host="))) return [...argv];
  const end = argv.indexOf("--");
  return end === -1 ? [...argv, "--host", thisHost()] : [...argv.slice(0, end), "--host", thisHost(), ...argv.slice(end)];
}
