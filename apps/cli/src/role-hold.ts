// The short hold both sides of a role's run take, so a send and an end never overlap (modelled in
// platform/state-machine/model/RoleRun.tla). A delivery or a start holds it round "read the open run, send, mark read";
// an end holds it round "read the thread, its queue and the inbox again, settle, record the end". It is never held over
// the wait for a successor note.
//
// It is a lease, `role-delivery:<team>:<role>`, with a new holder per call, so two calls in one process exclude each
// other too. A crash leaves it to lapse by itself. A holder beats it before each send and each settle and stops when it
// is lost, so a holder that stalled past the TTL does not act on it.
import { randomUUID } from "node:crypto";
import { AppError } from "./errors.ts";
import { warn } from "./output.ts";
import type { TeamRole } from "./team.ts";

/** Longer than the slowest T3 launch or send between two beats. */
const ROLE_HOLD_TTL_S = 5 * 60;
const ROLE_HOLD_WAIT_MS = 30_000;
const ROLE_HOLD_POLL_MS = 1_000;

/** The hold's lease, in the store or over the API. */
export interface RoleHoldBackend {
  /** True when `holder` now has it: it was free, or its last holder's TTL lapsed. */
  acquire(resource: string, holder: string, ttlS: number): Promise<boolean>;
  /** True while `holder` still has it live; never takes it again. */
  refresh(resource: string, holder: string): Promise<boolean>;
  release(resource: string, holder: string): Promise<unknown>;
}

/** A hold that was taken. */
export interface RoleHold {
  /** Beat it; false when it lapsed or another call has it, and the holder must stop. */
  refresh(): Promise<boolean>;
}

/** How long a call waits for a taken hold (30 seconds), and its clock. */
export interface RoleHoldWait {
  waitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Run `fn` under the role's hold, waiting for a taken one. `taken` is false when it stayed taken; `fn` then never ran. */
export async function withRoleHold<T>(
  backend: { hold: RoleHoldBackend },
  team: string,
  role: TeamRole,
  wait: RoleHoldWait,
  fn: (hold: RoleHold) => Promise<T>,
): Promise<{ taken: true; value: T } | { taken: false }> {
  const now = wait.now ?? Date.now;
  const sleep = wait.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitMs = wait.waitMs ?? ROLE_HOLD_WAIT_MS;
  const key = `role-delivery:${team}:${role}`;
  const holder = `role-delivery-${randomUUID()}`;
  const start = now();
  try {
    while (!(await backend.hold.acquire(key, holder, ROLE_HOLD_TTL_S))) {
      const left = waitMs - (now() - start);
      if (left <= 0) return { taken: false };
      await sleep(Math.min(ROLE_HOLD_POLL_MS, left));
    }
  } catch (err) {
    // The answer may have been lost after the grant, which would block the role until the TTL.
    await backend.hold.release(key, holder).catch(() => null);
    throw err;
  }
  try {
    return { taken: true, value: await fn({ refresh: () => backend.hold.refresh(key, holder) }) };
  } finally {
    await backend.hold.release(key, holder).catch((err: unknown) => warn(`role: ${key} was not released and lapses within ${ROLE_HOLD_TTL_S / 60} minutes: ${(err as Error).message}`));
  }
}

/** `withRoleHold` for a command a person runs: a hold that stays taken is refused. */
export async function requireRoleHold<T>(backend: { hold: RoleHoldBackend }, team: string, role: TeamRole, wait: RoleHoldWait, fn: (hold: RoleHold) => Promise<T>): Promise<T> {
  const got = await withRoleHold(backend, team, role, wait, fn);
  if (got.taken) return got.value;
  throw new AppError(`another delivery or end is working on the ${team} ${role} run; re-run in a moment (a hold left by a crash lapses within ${ROLE_HOLD_TTL_S / 60} minutes)`);
}

/** Beat the hold, or throw: what a delivery, a start and a person's end do before they touch T3. */
export async function keepRoleHold(hold: RoleHold, team: string, role: TeamRole, undone: string): Promise<void> {
  if (!(await hold.refresh())) throw new AppError(`this call lost its hold on the ${team} ${role} run, so ${undone}; re-run`);
}
