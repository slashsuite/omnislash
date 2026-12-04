// OS-311: run one claimed command job on THIS machine (`ob role tick`), never on the API server. `sh -c <command>`
// in the job's cwd, stdout and stderr read together as they arrive, the last 4000 characters kept, stopped after a
// timeout, and whatever it left running in its process group stopped when the shell exits. A command that cannot
// start, fails or times out is an outcome to record, never a thrown error.
import { homedir } from "node:os";
import { boundTail, OUTPUT_TAIL_MAX, type ClaimedCommand } from "./scheduled-jobs.ts";

/** How long a scheduled command may run before it is stopped. */
const COMMAND_TIMEOUT_MS = 5 * 60_000;

/**
 * The output kept while a command runs: `tail` plus `chunk`, cut to twice the stored size, so a command that prints
 * gigabytes holds a few kilobytes here. Pure.
 */
export function keepTail(tail: string, chunk: string): string {
  return boundTail(tail + chunk, OUTPUT_TAIL_MAX * 2);
}

export interface CommandOutcome {
  status: "succeeded" | "failed";
  exit_code: number | null;
  output_tail: string;
}

/** A job's cwd with a leading `~` read as the home directory. Pure aside from `home`. */
export function expandCwd(cwd: string | null, home: string = homedir()): string | undefined {
  if (cwd === null) return undefined;
  if (cwd === "~") return home;
  if (cwd.startsWith("~/")) return `${home}${cwd.slice(1)}`;
  return cwd;
}

/** Run a claimed command: exit 0 is `succeeded`, anything else (a non-zero exit, a timeout, no start) `failed`. */
/** `keepTail` is a seam so a test can watch the output held while the command runs. */
export async function runClaimedCommand(
  job: Pick<ClaimedCommand, "command" | "cwd">,
  opts: { timeoutMs?: number; keepTail?: typeof keepTail } = {},
): Promise<CommandOutcome> {
  const timeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS;
  const bound = opts.keepTail ?? keepTail;
  let tail = "";
  const keep = (chunk: string): void => {
    tail = bound(tail, chunk);
  };
  let proc: ReturnType<typeof Bun.spawn>;
  const cwd = expandCwd(job.cwd);
  try {
    proc = Bun.spawn(["sh", "-c", job.command], { ...(cwd === undefined ? {} : { cwd }), detached: true, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (err) {
    return { status: "failed", exit_code: null, output_tail: boundTail(`could not start: ${err instanceof Error ? err.message : String(err)}`) };
  }
  const drain = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      keep(decoder.decode(value, { stream: true }));
    }
    keep(decoder.decode());
  };
  // The command runs in its own process group, so this stops what it started too, not only the shell.
  const killGroup = (): void => {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      // The group is gone already; the shell itself may not be.
      try {
        proc.kill("SIGKILL");
      } catch {}
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
  }, timeoutMs);
  const drained = Promise.all([drain(proc.stdout as ReadableStream<Uint8Array>), drain(proc.stderr as ReadableStream<Uint8Array>)]).catch(() => {});
  try {
    await proc.exited;
  } finally {
    clearTimeout(timer);
  }
  // A child the command put in the background (`sleep 25 &`) would outlive the tick: the shell has ended, so the job
  // has, and what is left of its group is stopped.
  killGroup();
  // A child that left the group can still hold the pipes open: the output is read for a moment more, never waited on
  // for good.
  let grace: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([drained, new Promise((resolve) => (grace = setTimeout(resolve, 2000)))]);
  clearTimeout(grace);
  if (timedOut) {
    keep(`\n[stopped: still running after ${Math.round(timeoutMs / 1000)}s]`);
    return { status: "failed", exit_code: null, output_tail: boundTail(tail) };
  }
  const code = proc.exitCode;
  return { status: code === 0 ? "succeeded" : "failed", exit_code: code, output_tail: boundTail(tail) };
}
