// The gate's step logs: each step's whole output, kept under `<git common dir>/ob-gate/logs/<run>/`, so a flaky
// test's name is still there when the caller kept only the tail.
//
// A step writes into one pipe that this process copies to stderr and to the log. The step does not get the log
// file itself, because `> /dev/stderr` in a step would reopen that file and truncate it. Nothing in here may
// change a verdict: every failure is one warning, and the step goes on.

import { spawnSync } from "node:child_process";
import { closeSync, constants, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";

const KEEP_RUNS = 20;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** How long after a step's exit its pipe is still read, when a background child holds it open. */
const GRACE_MS = 1000;

type Warn = (what: string, err: unknown) => void;

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

function writeAll(fd: number, data: Uint8Array): void {
  for (let at = 0; at < data.length; ) {
    try {
      at += writeSync(fd, data, at, data.length - at);
    } catch (err) {
      // a non-blocking stderr whose reader is behind: wait for it, as the step itself would
      if (codeOf(err) !== "EAGAIN") throw err;
      Bun.sleepSync(5);
    }
  }
}

/** A progress line on stderr, through the same writes as the step output so the two stay in order. */
export function stderrLine(line: string): void {
  try {
    writeAll(2, Buffer.from(`${line}\n`));
  } catch {
    // nobody reads stderr any more; the gate still has a verdict to reach
  }
}

/** `raw` as one file name. */
export const safeName = (raw: string): string => raw.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80);

/** Make the run's log directory and prune old ones. Null when it could not be made. */
export function openRunLogs(logs: string, run: string, warn: Warn): string | null {
  const dir = join(logs, run);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    warn("cannot create the step log directory", err);
    return null;
  }
  try {
    pruneRunLogs(logs);
  } catch (err) {
    warn("cannot prune old step logs", err);
  }
  return dir;
}

/** Keep the newest 20 runs and every run under 24 hours old, which may be a gate still running in another worktree. */
export function pruneRunLogs(logs: string): void {
  const runs = readdirSync(logs).flatMap((name) => {
    const path = join(logs, name);
    const stat = statSync(path, { throwIfNoEntry: false }); // another gate may be pruning too
    return stat ? [{ path, at: stat.mtimeMs }] : [];
  });
  runs.sort((a, b) => b.at - a.at);
  for (const run of runs.slice(KEEP_RUNS)) {
    if (Date.now() - run.at > KEEP_MS) rmSync(run.path, { recursive: true, force: true });
  }
}

interface Pipe {
  log: number;
  /** Non-blocking, for this process. */
  read: number;
  /** Blocking, for the process that takes the pipe over from us. */
  spare: number;
  write: number;
}

function openPipe(path: string): Pipe {
  const fds: number[] = [];
  const open = (p: string, flags: number) => {
    const fd = openSync(p, flags, 0o600);
    fds.push(fd);
    return fd;
  };
  const fifo = `${path}.pipe`;
  try {
    const log = open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND);
    const made = spawnSync("mkfifo", ["-m", "600", fifo], { encoding: "utf8" });
    if (made.status !== 0) throw made.error ?? new Error(made.stderr.trim());
    const read = open(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    const write = open(fifo, constants.O_WRONLY);
    return { log, read, write, spare: open(fifo, constants.O_RDONLY) };
  } catch (err) {
    fds.forEach((fd) => closeSync(fd));
    rmSync(path, { force: true });
    throw err;
  } finally {
    rmSync(fifo, { force: true });
  }
}

/**
 * Run a step with its output copied to stderr and to the log at `path`, and return its exit code. `spawn` starts
 * it with the given fd as stdout and stderr; with no log it gets our own stderr (2).
 */
export async function runLogged(path: string | null, spawn: (fd: number) => { exited: Promise<number> }, warn: Warn): Promise<number> {
  let pipe: Pipe | null = null;
  try {
    if (path) pipe = openPipe(path);
  } catch (err) {
    warn("cannot open the step log", err);
  }
  if (!pipe) return await spawn(2).exited;
  const { log, read, spare, write } = pipe;
  try {
    let proc: { exited: Promise<number> };
    try {
      proc = spawn(write);
    } finally {
      closeSync(write);
    }
    if (!(await copy(read, log, proc.exited, warn))) {
      // A background child still holds the pipe. `cat` reads it from here on, so the child's next write does not
      // kill it; when the log cannot be written the output is dropped instead.
      try {
        Bun.spawn(["sh", "-c", "cat || exec cat >/dev/null"], { cwd: "/", stdin: spare, stdout: log, stderr: "ignore", detached: true }).unref();
      } catch (err) {
        warn("cannot keep reading a background child's output", err);
      }
    }
    return await proc.exited;
  } finally {
    for (const fd of [read, spare, log]) closeSync(fd);
  }
}

/** Copy the pipe to stderr and the log. True at its end; false when the step is over and something still holds it. */
async function copy(read: number, log: number, exited: Promise<number>, warn: Warn): Promise<boolean> {
  let exitedAt: number | null = null;
  void exited.then(() => (exitedAt = performance.now()));
  // a whole pipe's worth, so the first read after the exit takes all that the step itself left in it
  const buf = Buffer.alloc(64 * 1024);
  const sinks = [
    { fd: log, what: "cannot write the step log" },
    { fd: 2, what: "cannot copy the step output to stderr" },
  ];
  for (;;) {
    const over = exitedAt !== null && performance.now() - exitedAt > GRACE_MS;
    let n = -1;
    try {
      n = readSync(read, buf, 0, buf.length, null);
    } catch (err) {
      if (codeOf(err) !== "EAGAIN") {
        warn("cannot read the step output", err);
        return false;
      }
    }
    if (n === 0) return true;
    for (const sink of n > 0 ? [...sinks] : []) {
      try {
        writeAll(sink.fd, buf.subarray(0, n));
      } catch (err) {
        sinks.splice(sinks.indexOf(sink), 1);
        warn(sink.what, err);
      }
    }
    if (over) return false;
    // always yield, or a child that never stops writing would hide the step's exit
    await (n > 0 ? new Promise((r) => setImmediate(r)) : Bun.sleep(10));
  }
}
