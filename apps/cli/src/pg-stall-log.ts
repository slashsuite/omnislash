import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { isAbsolute } from "node:path";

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

const runner = /^pg-progress runner (enter|acquired|ready|error|test|drain|between|shutdown|finished|exhausted) (0|[1-9]\d{0,4})\n$/;
const observer = /^pg-progress observer (attempt|busy|clock|spawn|pipe|ready|exit|disarm|reuse|exhausted)\n$/;

const kinds = {
  E: "empty", R: "reset", I: "independent", T: "tracked", S: "store", F: "retire", Z: "return",
  C: "close", D: "drop", B: "rollback", A: "session", K: "terminate", H: "shape",
  L: "seed", P: "probe", X: "delete", Q: "sequences", W: "storeClose",
} as const;

// An index is recoverable only from an uninterrupted generation. Never
// resynchronise mid-drain, even on a syntactically valid callback begin.
function drainReader(generation: number) {
  let sequence = 0;
  let index = 0;
  let callback = "";
  let step = "";
  let completed = "";
  let resetFailed = false;
  let terminal = false;
  let sawError = false;
  let retirementFailed = false;
  return (line: string) => {
    const match = /^D([0-9a-z]{1,4})[.]([0-9a-z]{1,3})([A-Z])([+!-])\n$/.exec(line);
    if (!match || match[1] !== generation.toString(36) || match[2] !== (++sequence).toString(36)) return;
    const code = match[3]!;
    const edge = match[4]!;
    const kind = kinds[code as keyof typeof kinds];
    if (!kind) return;
    if (code === "Z") {
      if (callback || edge === "+" || sequence === 1) return;
      // Callback failures may be swallowed, but a rejected finish propagates.
      if (edge === "!" ? !sawError : retirementFailed) return;
    } else if ("ERITSF".includes(code)) {
      if (edge === "+") {
        if (callback || terminal || (code === "E" && index) || (code === "F" && !index)) return;
        callback = code;
        completed = "";
        resetFailed = false;
        if (code === "E" || code === "F") terminal = true;
        else index++;
      } else {
        if (callback !== code || step || (code === "E" && edge === "!")) return;
        if (edge === "!") {
          sawError = true;
          retirementFailed = code === "F";
        }
        if (code === "R" && edge === "-" && (resetFailed || (completed && !completed.startsWith("BAKH")))) return;
        // An earlier callback can release a later entry in the snapshot.
        // Its idempotent callback then completes without any substeps.
        if (code === "I" && edge === "-" && completed && completed !== "CD") return;
        callback = "";
      }
    } else {
      if (edge === "+") {
        if (step || resetFailed) return;
        const next = completed + code;
        // Stats resets have no substeps. Probe resets have a fixed prefix,
        // then optional seed, probe (possibly delete), and sequence work.
        if (callback === "R" ? !("BAKH".startsWith(next) || /^BAKHL?(PX?)?Q?$/.test(next))
          : callback === "I" ? !"CD".startsWith(next)
          : callback !== "S" || next !== "W") return;
        step = code;
      } else {
        if (step !== code) return;
        completed += step;
        resetFailed = callback === "R" && edge === "!";
        step = "";
      }
    }
    return { generation, index, kind, edge: edge === "+" ? "begin" : edge === "-" ? "end" : "error" };
  };
}

export function watchPgStalls(step: string, env: NodeJS.ProcessEnv, emit = (line: string) => writeSync(2, line),
  now = () => performance.now()) {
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
    let progress = 256 * 1024;
    let hardLimit = remaining + progress;
    let recordBytes = 0;
    let last: number | undefined;
    let nextSnapshot = 0;
    let snapshots = 0;
    const state = { runner: "unknown", ordinal: 0, observer: "unknown", exhausted: false };

    let readDrain: ReturnType<typeof drainReader> | undefined;
    let transition: ReturnType<ReturnType<typeof drainReader>>;
    let changed = 0;
    let highest = 0;
    let compact = false;

    function invalidate() {
      readDrain = undefined;
      transition = undefined;
    }

    function accept(line: string) {
      if (line.length > 128 || line.length > progress) return false;
      const run = runner.exec(line);
      const child = observer.exec(line);
      if (!run && !child) {
        const event = readDrain?.(line);
        if (!event) return false;
        compact = true;
        transition = event;
        changed = now();
        if (event.kind === "return") readDrain = undefined;
      }
      if (run) {
        const ordinal = Number(run[2]);
        if (run[1] !== "between" || state.runner !== "drain" || transition?.kind !== "return"
          || transition.edge !== "end" || transition.generation !== ordinal) invalidate();
        if (run[1] === "drain" && ordinal > highest && ordinal >= state.ordinal && !state.exhausted) {
          readDrain = drainReader(ordinal);
        }
        highest = Math.max(highest, run[1] === "test" ? ordinal - 1 : ordinal);
        state.runner = run[1]!;
        state.ordinal = ordinal;
      }
      if (child) state.observer = child[1]!;
      progress -= line.length;
      state.exhausted ||= progress < "pg-progress observer exit\n".length || state.runner === "exhausted" || state.observer === "exhausted";
      if (state.exhausted) invalidate();
      last = now();
      return true;
    }

    function publish() {
      if (last === undefined || snapshots >= 20) return;
      const at = now();
      if (at < nextSnapshot) return;
      const lastDrain = recordBytes ? undefined : transition && { ...transition, ageSeconds: Math.floor((at - changed) / 1000) };
      const live = "pg-progress-live " + JSON.stringify({ ...state, lastDrain, ageSeconds: Math.floor((at - last) / 1000) }) + "\n";
      if (emit(live) !== live.length) return stop();
      snapshots++;
      nextSnapshot = at + 90_000;
    }
    let output = 32 * 1024;
    let samples = 32;
    let line = "";
    let skip = false;
    if (offset) {
      if (readSync(fd, buf, 0, 1, offset - 1) !== 1) throw new Error();
      remaining--;
      hardLimit--;
      skip = buf[0] !== 10;
    }
    timer = setInterval(() => {
      if (fd === undefined) return;
      try {
        const next = fstatSync(fd).size;
        if (next < size) return stop();
        size = next;
        if (!hardLimit || size === offset) {
          publish();
          if (!hardLimit && snapshots >= 20) stop();
          return;
        }
        const length = Math.min(size - offset, buf.length, hardLimit);
        if (readSync(fd, buf, 0, length, offset) !== length) return stop();
        offset += length;
        hardLimit -= length;
        for (const part of buf.toString("latin1", 0, length).split(/(?<=\n)/)) {
          recordBytes += part.length;
          if (recordBytes > 4096 || /[\x80-\xff]/.test(part)) skip = true;
          if (!skip) line += part;
          if (!part.endsWith("\n")) continue;
          // Classify only complete records. The hard limit includes every fragment,
          // even when a record is dropped or never terminated.
          const live = skip ? undefined : project(line);
          if (skip || !accept(line)) {
            if (!live) invalidate();
            remaining -= recordBytes;
          }
          recordBytes = 0;
          if (remaining < 0) break;
          line = "";
          skip = false;
          if (!live || !samples) continue;
          if (live.length > output) {
            samples = 0;
            continue;
          }
          if (emit(live) !== live.length) return stop();
          output -= live.length;
          samples--;
        }
        if (remaining < 0 || (skip && recordBytes >= remaining)) hardLimit = 0;
        if (!hardLimit) invalidate();
        // A backed-up compact stream may span polls. Do not spend the next
        // snapshot on a callback whose completion is already in the file.
        if (!compact || offset === size || !hardLimit) publish();
        if (!hardLimit && (last === undefined || snapshots >= 20)) stop();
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
