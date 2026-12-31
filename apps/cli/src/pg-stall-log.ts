import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { isAbsolute } from "node:path";

// The observer lives in the test harness. Keep its wire vocabulary out of arbitrary summary text.
const stages = new Set([
  "templateCreate", "templateConnect", "apply", "recorded", "bare", "cached",
  "slotCreate", "slotConnect", "rollback", "session", "terminate", "shape", "seed",
  "probe", "delete", "sequences", "fixture", "prefix", "chain", "insert", "assert", "cleanup", "create", "connect",
  "register", "close", "drop", "build", "wait", "acquire", "reset", "invalidate", "release",
  "drain", "shutdown", "stop", "exit", "signal", "heartbeat", "complete",
]);
const counts = [
  "total", "active", "idle", "transaction", "lock", "lightweight", "io", "client", "ipc",
  "blockers", "creating", "checkpointStart", "checkpointDone", "otherIpc", "checkpointers",
];
const fields = [
  "phase", "at", "end", "pid", "present", "socket", "query", "backends", "pulse", "pending",
  "memoryDeltaBytes", "oomDelta", "oomKillDelta", "events", "lifecycle", "freeBytes", "freeInodes", "deadline",
];

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key));
}
function bounded(value: unknown, max = 120_000) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function project(line: string) {
  if (!line.startsWith("pg-stall ")) return;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(9));
  } catch {
    return;
  }
  if (!record(value, fields)) return;
  const { phase, at, end, pulse, present, socket, query, backends, pending } = value;
  if (typeof phase !== "string" || !["migration", "document", "cleanup", "export"].includes(phase)
    || !bounded(at) || !bounded(end) || !(pulse === null || bounded(pulse))
    || !(present === null || typeof present === "boolean")
    || !(socket === null || (typeof socket === "string" && ["absent", "failed", "unverified", "ok"].includes(socket)))
    || !(query === null || query === "ok" || query === "failed")
    || !Array.isArray(pending) || pending.length > 32) return;

  const totals: Record<string, number> = {};
  if (backends !== null) {
    if (!record(backends, counts)) return;
    for (const key of counts) {
      const n = backends[key];
      if (typeof n !== "number" || !bounded(n, 99_999_999)) return;
      totals[key] = n;
    }
  }
  const waits = [];
  for (const item of pending) {
    if (!Array.isArray(item) || item.length !== 3 || !bounded(item[0]) || !stages.has(item[1])) return;
    waits.push([item[0], item[1]]);
  }
  return "pg-stall-live " + JSON.stringify({
    phase, at, end, pulse, present, socket, query, backends: backends === null ? null : totals, pending: waits,
  }) + "\n";
}

// Best effort only. Keep the original descriptor across polls, even if the path is replaced.
export function watchPgStalls(step: string, env: NodeJS.ProcessEnv, emit = (line: string) => writeSync(2, line)) {
  let fd: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  function stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* diagnostics cannot change the verdict */ }
      fd = undefined;
    }
  }

  try {
    const path = env.GITHUB_STEP_SUMMARY;
    if (step !== "moon" || env.GITHUB_ACTIONS !== "true" || env.GITHUB_REPOSITORY !== "slashsuite/omnislash"
      || !path || !isAbsolute(path) || path.includes("\0") || Buffer.byteLength(path) > 4096) return stop;
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
      stop();
      return stop;
    }
    const buf = Buffer.alloc(64 * 1024);
    let offset = stat.size;
    let size = offset;
    let remaining = 1024 * 1024;
    let output = 32 * 1024;
    let samples = 32;
    let line = "";
    let skip = false;
    if (offset) {
      if (readSync(fd, buf, 0, 1, offset - 1) !== 1) throw new Error();
      remaining--;
      skip = buf[0] !== 10;
    }
    timer = setInterval(() => {
      if (fd === undefined) return;
      try {
        const next = fstatSync(fd).size;
        if (next < size) return stop();
        size = next;
        if (size === offset) return;
        const length = Math.min(size - offset, buf.length, remaining);
        if (readSync(fd, buf, 0, length, offset) !== length) return stop();
        offset += length;
        remaining -= length;
        // The observer encodes ASCII JSON. Drop a bad or overlong record through its delimiter.
        for (const part of buf.toString("latin1", 0, length).split(/(?<=\n)/)) {
          if (line.length + part.length > 4096 || /[\x80-\xff]/.test(part)) skip = true;
          if (!skip) line += part;
          if (!part.endsWith("\n")) continue;
          const live = skip ? undefined : project(line);
          line = "";
          skip = false;
          if (!live) continue;
          if (live.length > output || emit(live) !== live.length) return stop();
          output -= live.length;
          if (--samples === 0 || !output) return stop();
        }
        if (!remaining) stop();
      } catch {
        stop();
      }
    }, 250);
    timer.unref();
  } catch {
    stop();
  }
  return stop;
}
