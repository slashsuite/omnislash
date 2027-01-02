import { dlopen, FFIType } from "bun:ffi";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";










































export type FlockFn = (fd: number, op: number) => number;

const LOCK_SH = 1;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

/** How long an acquire polls before it gives up. */
const LOCK_WAIT_MS = 5_000;

let binding: { flock: FlockFn } | null | undefined;

/** The libc `flock`, looked up once. `null` means this platform has no usable binding. */
export function systemFlock(): FlockFn | null {
  if (binding === undefined) {
    try {
      const lib = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
        flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      });
      binding = { flock: lib.symbols.flock as unknown as FlockFn };
    } catch {
      binding = null;
    }
  }
  return binding?.flock ?? null;
}

export interface FileHold {
  release(): void;
}

/** The hold handed out when there is nothing to lock with: releasing it is a no-op. */
const UNLOCKED: FileHold = { release() {} };

export interface AcquireOptions {
  /** How long to keep trying. The first attempt always happens, even at 0. */
  waitMs?: number;
  /** How long to sleep between attempts. */
  pollMs?: number;
  /**
   * The binding to lock with. Left out, the system one is used. Passed as `null` it stands for a
   * platform with no flock at all, which is how the degrade path is tested without an odd machine.
   */
  flock?: FlockFn | null;
  /**
   * Refuse (`null`) instead of handing back a no-op hold when there is no flock or the lock file cannot be
   * opened. For a caller that must fail closed rather than run unlocked (OB-1935, the OAuth state store).
   */
  strict?: boolean;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Take a `shared` or `exclusive` hold on `path`, polling until `waitMs` runs out.
 *
 * Returns the hold, or `null` when the wait ran out with someone else still holding it. `null` is a
 * REFUSAL, and the caller decides what that means: a refresh gives up and leaves the replica where it
 * is (a slightly stale replica is fine, a hung `ob` is not), while a reader carries on unprotected
 * rather than failing a command it could have answered.
 */
export function acquireFileLock(
  path: string,
  kind: "shared" | "exclusive",
  opts: AcquireOptions = {},
): FileHold | null {
  const flock = opts.flock === undefined ? systemFlock() : opts.flock;
  if (!flock) return opts.strict ? null : UNLOCKED;

  let fd: number;
  try {
    mkdirSync(dirname(path), { recursive: true });
    fd = openSync(path, "a+");
  } catch {

    return opts.strict ? null : UNLOCKED;
  }

  const op = (kind === "shared" ? LOCK_SH : LOCK_EX) | LOCK_NB;
  const deadline = Date.now() + (opts.waitMs ?? LOCK_WAIT_MS);
  const pollMs = opts.pollMs ?? 10;
  for (;;) {
    if (flock(fd, op) === 0) {
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          try {
            flock(fd, LOCK_UN);
          } finally {
            closeSync(fd);
          }
        },
      };
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      closeSync(fd);
      return null;
    }
    sleep(Math.max(1, Math.min(pollMs, left)));
  }
}
