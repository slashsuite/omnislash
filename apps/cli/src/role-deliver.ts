// Delivery into a role's run (OS-56): what `ob send` and a builder's handoff do once the message is stored.
//
// The role's unread messages go into its open run on this machine's T3 (queued, so a busy thread finishes its turn
// first). With no open run, `ob role start`'s path opens one whose start brief lists every unread message. A run open on
// another machine's T3 is left alone: the messages stay unread for that run, or the next one, to read.
//
// All of it runs under the role's hold (role-hold.ts), so no run is ended between the read of the open run and the mark.
// A hold that stays taken leaves the messages stored and unread for the next delivery.
//
// The store half (rows, runs) goes through the backends, so the same procedure serves the store and the API client;
// T3 is always the caller's own.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { InboxBackend } from "./commands/inbox.ts";
import type { RoleBackend } from "./commands/role.ts";
import type { RoleMessage } from "./inbox.ts";
import { keepRoleHold, withRoleHold, type RoleHold, type RoleHoldWait } from "./role-hold.ts";
import { MissingThreadError, roleHost, roleRunHolder, runLocation, runPlace, type RoleRun } from "./role-run.ts";
import { t3BaseUrl } from "./t3/client.ts";
import type { T3Seam } from "./t3/dispatch.ts";
import { teamAllowsMachine, type TeamRole } from "./team.ts";

/** What a delivery did. `ids` are the messages marked read by the run. */
export type DeliverOutcome =
  | { kind: "idle" }
  /** The role's hold stayed taken: nothing was sent, and the messages are still unread. */
  | { kind: "held" }
  | { kind: "other-host"; run: RoleRun; host: string }
  /** The team does not run on this machine: nothing was started or sent, and the messages are still unread. */
  | { kind: "other-machine"; team: string; host: string; machines: string[] }
  /** The run's thread was missing on a first read: nothing was sent or opened, and the messages are still unread. */
  | { kind: "missing"; run: RoleRun; since: string }
  | { kind: "started"; run: RoleRun; thread_id: string; ids: number[]; queuedCount?: number; auto_settle_warning: string | null }
  | { kind: "queued"; run: RoleRun; thread_id: string; ids: number[] };

/**
 * The T3 request id a queued message carries, so a retry of one message is one delivery. T3 dedups request ids
 * across every thread, and message ids restart at 1 in each store, so the id names the thread too (OS-212): two
 * stores' message 1 are two deliveries, never one swallowed as a repeat of the other. Pure.
 */
function roleMessageRequestId(threadId: string, id: number): string {
  return `ob-role-msg-${threadId}-${id}`;
}

/**
 * The text a queued message arrives as: its body, then one line naming it. The body comes first because `ob close`
 * finds a held readying note by its first line (`isReadyingNoteFor`) and withdraws it once the ticket has landed. Pure.
 */
function queuedText(m: RoleMessage): string {
  const ref = m.ref ? ` ${m.ref}` : "";
  return [m.body, "", `(inbox #${m.id} from ${m.from_actor}, ${m.kind}${ref}; marked read by this run)`].join("\n");
}

/**
 * Deliver a role's unread messages into its run, starting one when none is open. Throws when T3 cannot be reached or
 * refuses; messages T3 took before that are marked read first, so a retry sends only the rest.
 */
export async function deliverToRole(
  backend: RoleBackend,
  inbox: Pick<InboxBackend, "list" | "read">,
  seam: () => Promise<T3Seam>,
  team: string,
  role: TeamRole,
  wait: RoleHoldWait = {},
): Promise<DeliverOutcome> {
  const unread = async () => (await inbox.list(team, role, false)).length > 0;
  if (!(await unread())) return { kind: "idle" };
  const got = await withRoleHold(backend, team, role, wait, async (hold) => ((await unread()) ? deliverHeld(backend, inbox, seam, team, role, hold) : ({ kind: "idle" } as const)));
  if (got.taken) return got.value;
  // The holder may have been another delivery, which took these messages too.
  return (await unread()) ? { kind: "held" } : { kind: "idle" };
}

async function deliverHeld(
  backend: RoleBackend,
  inbox: Pick<InboxBackend, "list" | "read">,
  seam: () => Promise<T3Seam>,
  team: string,
  role: TeamRole,
  hold: RoleHold,
): Promise<DeliverOutcome> {
  const local = t3BaseUrl();
  // Imported here, not at the top: the handoff (t3/dispatch.ts) imports this module, and commands/role.ts imports dispatch.
  const { startRoleRun } = await import("./commands/role.ts");
  if (role === "architect") {
    const { pendingHandoff } = await import("./role-handoff.ts");
    if (await pendingHandoff(backend, team, hold)) return { kind: "held" };
  }
  const host = roleHost(backend);
  const [open] = await backend.open(team, role);
  const place = open ? runPlace(open, host, local) : "here";
  if (open && place === "elsewhere") return { kind: "other-host", run: open, host: runLocation(open, host) };

  // A team that runs only on other machines gets nothing here: the allowed machine's next delivery takes the messages.
  const view = await backend.team.show(team);
  if (view && !teamAllowsMachine(view.machines, host)) return { kind: "other-machine", team, host, machines: view.machines };

  // A run with no machine recorded whose thread this T3 does not know may be live on another machine: leave it be.
  if (open?.thread_id && place === "unknown") {
    const { readTeamThread } = await import("./t3/dispatch.ts");
    if ((await readTeamThread(await seam(), open.thread_id)).kind === "refused") return { kind: "other-host", run: open, host: "a machine not recorded" };
  }

  // Reuses the open run while its thread is live, else ends it as gone and opens one (whose brief marks its inbox read).
  const s = await seam();
  let started: Awaited<ReturnType<typeof startRoleRun>>;
  try {
    started = await startRoleRun(backend, team, role, s, hold);
  } catch (err) {
    // A first miss keeps the run: the messages wait for the next tick, and no second run is opened early.
    if (err instanceof MissingThreadError) return { kind: "missing", run: err.run, since: err.since };
    throw err;
  }
  return drainRoleInbox(inbox, team, role, hold, s, started);
}

export async function drainRoleInbox(
  inbox: Pick<InboxBackend, "list" | "read">, team: string, role: TeamRole, hold: RoleHold,
  s: T3Seam, started: import("./commands/role.ts").RoleStartOutcome,
): Promise<DeliverOutcome> {
  const reader = roleRunHolder(started.run.id);
  const briefIds = started.inbox_ids;
  const queued: number[] = [];
  // Two looks: the second takes a message whose own delivery is waiting for this hold.
  for (let look = 0; look < 2; look++) {
    // Anything still unread and not in the brief: every message for a reused run, and only a late arrival for a new one.
    const pending = (await inbox.list(team, role, false)).filter((m) => !briefIds.includes(m.id) && !queued.includes(m.id));
    if (pending.length === 0) break;
    const took: number[] = [];
    let sendError: unknown = null;
    for (const m of pending) {
      try {
        await keepRoleHold(hold, team, role, `message ${m.id} was not sent and stays unread`);
        await s.send({ threadId: started.thread_id, message: queuedText(m), mode: "queue", clientRequestId: roleMessageRequestId(started.thread_id, m.id) });
      } catch (err) {
        sendError = err;
        break;
      }
      took.push(m.id);
    }
    // What T3 took is marked read before a send error is raised, so a retry sends only the rest.
    if (took.length > 0) await inbox.read(team, role, took, reader);
    if (sendError !== null) throw sendError;
    queued.push(...took);
  }
  const ids = [...briefIds, ...queued];
  return started.created
    ? { kind: "started", run: started.run, thread_id: started.thread_id, ids, ...(queued.length ? { queuedCount: queued.length } : {}), auto_settle_warning: started.auto_settle_warning }
    : { kind: "queued", run: started.run, thread_id: started.thread_id, ids };
}

/** One line for what a delivery did, after `<team> <role>: `. Pure. */
export function renderDelivery(d: DeliverOutcome): string {
  if (d.kind === "idle") return "nothing unread to deliver";
  if (d.kind === "held") return "its run is ending or taking another delivery; message stored, the next tick delivers it";
  if (d.kind === "other-host") return `run ${d.run.id} is open on ${d.host}; message stored`;
  if (d.kind === "missing") return `run ${d.run.id}'s thread is missing (first seen ${d.since}); the message stays unread and the next tick retries`;
  if (d.kind === "other-machine") return `team ${d.team} runs only on ${d.machines.join(", ")}; message stored`;
  const n = `${d.ids.length} message${d.ids.length === 1 ? "" : "s"}`;
  if (d.kind === "started") return `run ${d.run.id} opened, thread ${d.thread_id}, with ${n} ${d.queuedCount ? `delivered (${d.queuedCount} queued)` : "in its start brief"}, marked read by ${roleRunHolder(d.run.id)}`;
  return `${n} queued into run ${d.run.id}, thread ${d.thread_id}, marked read by ${roleRunHolder(d.run.id)}`;
}

/** The good-night lock file under a home directory (skills/ob-good-night): one ISO timestamp, the lock's end. Pure. */
export function nightLockPath(home: string): string {
  return join(home, ".cache", "ob-good-night");
}

/**
 * When the good-night lock ends, while it holds: read at call time from `$HOME/.cache/ob-good-night`. A missing,
 * empty or unparseable file, or a time not in the future, is unlocked (null). `ob role tick` writes findings under the
 * lock but starts and sends nothing; `ob send` does not read it.
 */
export function nightLockedUntil(now: Date = new Date(), home: string = process.env.HOME || homedir()): string | null {
  let raw: string;
  try {
    raw = readFileSync(nightLockPath(home), "utf8").trim();
  } catch {
    return null;
  }
  if (!raw) return null;
  const until = Date.parse(raw);
  if (!Number.isFinite(until) || until <= now.getTime()) return null;
  return raw;
}
