import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import type { Cluster } from "./cluster.ts";

// Separate process-local allowances. Charge child acknowledgements before spawn,
// even if the child never starts. All records are fixed ASCII under 48 bytes.
const budgets = { runner: 128 * 1024, observer: 128 * 1024 };
type Runner = "enter" | "acquired" | "ready" | "error" | "test" | "drain" | "between" | "shutdown" | "finished";
type Observer = "attempt" | "busy" | "clock" | "spawn" | "pipe" | "exit" | "disarm" | "reuse";

function progress(source: "runner" | "observer", phase: Runner | Observer, ordinal = 0, compact?: string) {
  const env = process.env;
  const path = env.GITHUB_STEP_SUMMARY;
  if (!budgets[source] || env.GITHUB_ACTIONS !== "true" || env.GITHUB_REPOSITORY !== "slashsuite/omnislash"
    || env.MOON_PROJECT_ID !== "cli-db" || env.MOON_TASK_ID !== "test" || env.MOON_TARGET !== "cli-db:test"
    || !path?.startsWith("/") || Buffer.byteLength(path) > 4096 || path.includes("\0")) return false;
  const reserve = phase === "attempt" ? 48 : 0;
  const exhausted = compact === "" || budgets[source] < 96 + reserve || ordinal > 99999;
  const line = compact && !exhausted ? compact : `pg-progress ${source} ${exhausted ? "exhausted" : phase}${source === "runner" ? " " + Math.min(ordinal, 99999) : ""}\n`;
  budgets[source] = exhausted ? 0 : budgets[source] - line.length - reserve;
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      if (fstatSync(fd).isFile()) {
        const written = writeSync(fd, line);
        // A partial marker must not absorb the next stall sample.
        if (written > 0 && written < line.length) writeSync(fd, "\n");
      }
    } finally {
      closeSync(fd);
    }
  } catch { /* Independent of stall sampling and test outcomes. */ }
  return !exhausted;
}

let ordinal = 0;
export function runnerProgress(phase: Runner) {
  if (phase === "test" && ordinal < 100000) ordinal++;
  progress("runner", phase, ordinal);
}

// One afterEach drain per ordinal. Keep the generation on every record and
// number transitions so a lost write cannot shift the inferred callback index.
const codes = {
  empty: "E", reset: "R", independent: "I", tracked: "T", store: "S", retire: "F", return: "Z",
  close: "C", drop: "D", rollback: "B", session: "A", terminate: "K", shape: "H",
  seed: "L", probe: "P", delete: "X", sequences: "Q", storeClose: "W",
} as const;
export type DrainTrace = (kind: keyof typeof codes, edge: "+" | "-" | "!") => void;

export function drainProgress(): DrainTrace {
  if (process.env.MOON_TARGET !== "cli-db:test" || process.env.GITHUB_ACTIONS !== "true") return idle;
  const generation = ordinal;
  let sequence = 0;
  return (kind, edge) => {
    const frame = ++sequence > 46655 ? "" :
      `D${generation.toString(36)}.${sequence.toString(36)}${codes[kind]}${edge}\n`;
    progress("runner", "drain", generation, frame);
  };
}

function mark(phase: Observer) {
  return progress("observer", phase);
}

const stages = [
  "templateCreate", "templateConnect", "apply", "recorded", "bare", "cached",
  "slotCreate", "slotConnect", "rollback", "session", "terminate", "shape", "seed",
  "probe", "delete", "sequences", "fixture", "prefix", "chain", "insert", "assert", "cleanup", "create", "connect",
  "register", "close", "drop", "build", "wait", "acquire", "reset", "invalidate", "release",
  "drain", "shutdown", "stop", "exit", "signal", "heartbeat", "complete",
] as const;
type Stage = typeof stages[number];
const results = ["begin", "end", "error", "connection", "timeout"] as const;
type Result = typeof results[number];
type Emit = (stage: Stage, result: Result, value?: number, span?: number) => void;
let emit: Emit | undefined;
let nextSpan = 0;
let observedPid: number | undefined;
type Fixture = Pick<Cluster, "pid" | "dir">;
let attach: ((cluster: Fixture) => void) | undefined;

export function attachCluster(cluster: Fixture) {
  attach?.(cluster);
}

export const schedules = {
  migration: [12000, 18000, 20500, 25000, 31000],
  document: [3000],
  cleanup: [3000],
  export: [60000],
} as const;
type Phase = keyof typeof schedules;

function category(error: unknown): Result {
  try {
    const code = (error as { code?: unknown })?.code;
    if (code === "ETIMEDOUT" || code === "57014") return "timeout";
    if (code === "ECONNRESET" || code === "ERR_POSTGRES_CONNECTION_CLOSED") return "connection";
  } catch {
    // Even a throwing getter must leave the original exception intact.
  }
  return "error";
}

function idle(..._errors: unknown[]) {}

export function begin(stage: Stage, value?: number, send = emit) {
  if (!send) return idle;
  const span = ++nextSpan;
  send(stage, "begin", value, span);
  return (...errors: unknown[]) => send(stage, errors.length ? category(errors[0]) : "end", value, span);
}

export function timed<T>(stage: Stage, work: () => Promise<T>, ordinal?: number, send = emit): Promise<T> {
  if (!send) return work();
  const end = begin(stage, ordinal, send);
  try {
    return work().then((result) => { end(); return result; }, (error) => { end(error); throw error; });
  } catch (error) {
    end(error);
    throw error;
  }
}

// Tee the existing timed spans without installing an observer or changing
// which process owns its pending operations.
export function drainTimer(trace?: DrainTrace) {
  if (!trace || trace === idle) return timed;
  return <T>(stage: Stage & keyof typeof codes, work: () => Promise<T>) => {
    const current = emit;
    return timed(stage, work, undefined, (name, result, value, span) => {
      trace(stage, result === "begin" ? "+" : result === "end" ? "-" : "!");
      current?.(name, result, value, span);
    });
  };
}

export function clusterEvent(pid: number, event: "stop" | "exit" | "signal", code?: number) {
  if (pid === observedPid) emit?.(event, "end", code);
}

// A slow migration keeps its follow-up schedule while later leases come and go.
// Reuse that interpreter, and reap a closing one before starting the next lease.
let retiring: Promise<void> | undefined;
let armLease: ((phase: LeasePhase, cluster?: Fixture) => () => void) | undefined;
export type LeasePhase = Exclude<Phase, "migration">;

export async function observeLease(phase: LeasePhase, cluster?: Fixture) {
  if (retiring) await retiring;
  return armLease ? armLease(phase, cluster) : startObserver(cluster, phase);
}

// Both sides sample Linux boot time. Anchor the parent's high-resolution relative stamps once,
// even if it never gets a second turn on the event loop. /proc/uptime has 10 ms resolution.
export function observe(cluster?: Fixture) {
  return startObserver(cluster, "migration");
}

function startObserver(cluster: Fixture | undefined, phase: Phase) {
  if (process.platform !== "linux") return idle;
  const report = mark("attempt");
  if (emit || retiring) { mark("busy"); return idle; }
  let failure: Observer = "clock";
  try {
    const start = performance.now();
    const boot = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000;
    if (!Number.isFinite(boot) || performance.now() - start > 25) { mark("clock"); return idle; }
    failure = "spawn";
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const child = Bun.spawn(["/usr/bin/python3", "-I", "-S", "-c", observer], {
      env: {}, stdin: "pipe", stdout: "ignore", stderr: "inherit",
    });
    failure = "pipe";
    child.unref();
    const sink = child.stdin;
    const elapsed = () => Math.round(performance.now() - start);
    const schedule = schedules[phase];
    const limit = schedule[schedule.length - 1]! + 1000;
    let leaseLimit = 0;
    let count = 0;
    let clockRejected = false;
    const reaped = child.exited.then(code => { clockRejected = code === 65; }, idle);
    const close = (reason: Observer = "disarm") => {
      if (emit !== send) return reaped;
      clearInterval(pulse);
      emit = undefined;
      armLease = undefined;
      attach = undefined;
      observedPid = undefined;
      try { void Promise.resolve(sink.end()).catch(() => {}); } catch { /* already closed */ }
      retiring = reaped.then(() => {
        if (!clockRejected) mark(reason);
        retiring = undefined;
      });
      return retiring;
    };
    const write = (fields: unknown[]) => {
      try {
        const written = sink.write(JSON.stringify(fields) + "\n");
        if (typeof written !== "number") void written.catch(() => close("pipe"));
        void Promise.resolve(sink.flush()).catch(() => close("pipe"));
      } catch { void close("pipe"); }
    };
    const send: Emit = (stage, result, value, span) => {
      if (emit !== send || count++ >= 1024) return;
      write([elapsed(), stage, result, value, span]);
    };
    const pulse = setInterval(() => {
      if (elapsed() >= Math.max(limit, leaseLimit)) void close();
      else send("heartbeat", "end");
    }, 250).unref();
    void child.exited.then(
      // The boot clock can reach the final deadline before the relative clock
      // (10 ms uptime resolution plus the accepted 25 ms anchor read).
      (code) => close(code === 0 && elapsed() + 35 >= Math.max(limit, leaseLimit) - 1000 ? "disarm" : "exit"),
      () => close("exit"),
    );
    observedPid = cluster?.pid;
    emit = send;
    attach = ({ pid, dir }) => {
      observedPid = pid;
      write([pid, dir]);
    };
    write([process.pid, boot, cluster?.pid, cluster?.dir, summary && summary.length <= 4096 ? summary : null, phase, schedule, report]);
    if (phase === "migration" && emit === send) {
      armLease = (name, fixture) => {
        if (leaseLimit) { mark("busy"); return idle; }
        mark("reuse");
        const at = elapsed();
        leaseLimit = at + schedules[name][0] + 1000;
        count = 0;
        observedPid = fixture?.pid;
        write([fixture?.pid, fixture?.dir]);
        write([at, name, schedules[name][0]]);
        return () => {
          if (emit !== send) return reaped;
          write([elapsed(), "disarm", null]);
          leaseLimit = 0;
          if (elapsed() >= limit) return close();
          if (emit === send) mark("disarm");
        };
      };
    }
    return () => {
      if (emit !== send) return reaped;
      write([elapsed(), "complete", "end", null, null]);
      if (phase !== "migration" || (elapsed() < 19_000 && !leaseLimit)) return close();
    };
  } catch {
    mark(failure);
    return idle;
  }
}

// Only aggregates cross the socket. Keep checkpointer processes out of client totals.
export const activityQuery = `WITH activity AS (
  SELECT *, state = 'active' AND query ~* '^[[:space:]]*CREATE[[:space:]]+DATABASE([[:space:]]|$)' AS creating
  FROM pg_stat_activity WHERE pid <> pg_backend_pid()
)
SELECT count(*) AS total,
  count(*) FILTER (WHERE state='active') AS active,
  count(*) FILTER (WHERE state='idle') AS idle,
  count(*) FILTER (WHERE state LIKE 'idle in transaction%') AS transaction,
  count(*) FILTER (WHERE wait_event_type='Lock') AS lock,
  count(*) FILTER (WHERE wait_event_type='LWLock') AS lightweight,
  count(*) FILTER (WHERE wait_event_type='IO') AS io,
  count(*) FILTER (WHERE wait_event_type='Client') AS client,
  count(*) FILTER (WHERE wait_event_type='IPC') AS ipc,
  coalesce(sum(cardinality(pg_blocking_pids(pid))),0) AS blockers,
  count(*) FILTER (WHERE creating) AS creating,
  count(*) FILTER (WHERE creating AND wait_event_type='IPC' AND wait_event='CheckpointStart') AS "checkpointStart",
  count(*) FILTER (WHERE creating AND wait_event_type='IPC' AND wait_event='CheckpointDone') AS "checkpointDone",
  count(*) FILTER (WHERE creating AND wait_event_type='IPC' AND wait_event NOT IN ('CheckpointStart','CheckpointDone')) AS "otherIpc",
  (SELECT count(*) FROM activity WHERE backend_type='checkpointer') AS checkpointers
FROM activity WHERE backend_type='client backend'`;

// A separate interpreter keeps sampling even during a synchronous Bun stall. No DB client,
// config files, subprocesses or TCP fallback. Only send a trust startup packet after checking
// the kernel's peer credentials on the connected socket. Never forward interpreter errors.
export const observer = String.raw`
import os, sys, time, select, signal, socket, struct, json, stat, re, collections
signal.alarm(35)
stages = set(${JSON.stringify(stages)})
results = set(${JSON.stringify(results)})
def read(path):
    with open(path) as f:
        return f.read(4096)

def memory():
    try:
        path = read("/proc/self/cgroup").split("0::")[1].strip()
        base = "/sys/fs/cgroup" + path.rstrip("/") + "/memory."
        events = dict(line.split() for line in read(base+"events").splitlines())
        return [int(read(base+"current")), int(events["oom"]), int(events["oom_kill"])]
    except Exception:
        return [None]*3

def elapsed():
    return round(time.clock_gettime(time.CLOCK_BOOTTIME)*1000 - boot)

def timeout(*args):
    raise TimeoutError()

def receive(s, n):
    data = s.recv(n, socket.MSG_WAITALL)
    if len(data) != n:
        raise EOFError()
    return data

# Fixed count columns only. No text from the wire enters the report.
columns = "total active idle transaction lock lightweight io client ipc blockers creating checkpointStart checkpointDone otherIpc checkpointers".split()
query = b"""${activityQuery}"""+b"\0"

def counts(s):
    startup = struct.pack("!I",196608)+b"user\0ob\0database\0postgres\0\0"
    s.sendall(struct.pack("!I",len(startup)+4)+startup)
    sent = False
    for _ in range(64):
        kind, size = struct.unpack("!cI",receive(s,5))
        if not 4 <= size <= 4096:
            raise ValueError()
        data = receive(s,size-4) if size > 4 else b""
        if kind == b"Z":
            if sent:
                raise ValueError()
            sent = True
            s.sendall(b"Q"+struct.pack("!I",4+len(query))+query)
        if kind == b"E":
            raise ValueError()
        if kind == b"D" and sent:
            row = {}
            i = 2
            if struct.unpack_from("!H",data)[0] != len(columns):
                raise ValueError()
            for key in columns:
                n = struct.unpack_from("!I",data,i)[0]
                if not 1 <= n <= 8:
                    raise ValueError()
                row[key] = int(data[i+4:i+4+n])
                i += 4+n
            s.sendall(b"X\0\0\0\4")
            return row
    raise ValueError()

def health(out):
    if type(pid) is not int or pid <= 1 or not root or not re.fullmatch(r"/(?:[\w.-]+/)*ob-cli-pg/ob-pg-[a-f0-9]{12}",root):
        return
    if os.path.realpath(root) != root:
        return
    try:
        os.kill(pid,0)
        out["present"] = True
    except ProcessLookupError:
        out["present"] = False
    try:
        fs = os.statvfs(root)
        out.update(freeBytes=fs.f_bavail*fs.f_frsize, freeInodes=fs.f_favail)
    except OSError:
        pass
    if not out["present"] or read(root+"/owner").strip() != str(parent):
        return
    path = root+"/s/.s.PGSQL.5432"
    try:
        mode = os.lstat(path).st_mode
    except FileNotFoundError:
        out["socket"] = "absent"
        return
    lines = read(root+"/data/postmaster.pid").splitlines()
    if lines[:2] != [str(pid),root+"/data"] or lines[3:5] != ["5432",root+"/s"]:
        return
    if not stat.S_ISSOCK(mode) or os.path.realpath(path) != path:
        return
    with socket.socket(socket.AF_UNIX) as s:
        out["socket"] = "failed"
        s.connect(path)
        peer, uid, _ = struct.unpack("3i",s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if peer != pid or uid != os.getuid():
            out["socket"] = "unverified"
            return
        out["socket"] = "ok"
        out["query"] = "failed"
        out["backends"] = counts(s)
        out["query"] = "ok"

def append(line):
    if summary and os.path.isabs(summary) and os.path.isfile(summary):
        try:
            fd = os.open(summary,os.O_WRONLY|os.O_APPEND|os.O_NOFOLLOW|os.O_NONBLOCK)
            try:
                if stat.S_ISREG(os.fstat(fd).st_mode):
                    written = os.write(fd,line)
                    if 0 < written < len(line) and line.startswith(b"pg-progress "):
                        os.write(fd,b"\n")
            finally:
                os.close(fd)
        except OSError:
            pass

def sample(window):
    out = dict(phase=window.phase,at=elapsed()-window.start,pid=pid if type(pid) is int else None,
               present=None,socket=None,query=None,backends=None)
    signal.setitimer(signal.ITIMER_REAL,0.8)
    try:
        health(out)
    except TimeoutError:
        out["deadline"] = True
    except Exception:
        pass
    finally:
        signal.setitimer(signal.ITIMER_REAL,0)
    signal.setitimer(signal.ITIMER_REAL,0.5)
    current = memory()
    out["memoryDeltaBytes"],out["oomDelta"],out["oomKillDelta"] = [
        a-b if a is not None and b is not None else None for a,b in zip(current,window.initial)]
    out.update(end=elapsed()-window.start,pulse=window.pulse,events=list(window.events),
               pending=list(window.pending.values())[:32],lifecycle=window.life)
    line = ("pg-stall "+json.dumps(out,separators=(",",":"))+"\n").encode()
    if len(line)>4096:
        return
    append(line)
    if select.select([], [2], [], 0)[1]:
        try:
            os.write(2,line)
        except OSError:
            pass

class Window:
    def __init__(self, phase, start, schedule):
        self.phase, self.start = phase, start
        self.due = collections.deque(start+t for t in schedule)
        self.initial = memory()
        self.events = collections.deque(maxlen=32)
        self.pending = {}
        self.life = {}
        self.pulse = None

    def event(self, at, stage, result, value, span):
        at -= self.start
        if stage == "heartbeat":
            self.pulse = at
            return
        if result == "begin":
            self.pending[span] = [at,stage,value]
        elif span is not None:
            self.pending.pop(span,None)
        self.events.append([at,stage,result,value])
        if stage in ("stop","exit","signal","complete"):
            self.life[stage] = [at,value]

def run():
    global parent,boot,pid,root,summary
    parent,boot,pid,root,summary,phase,schedule,*report = json.loads(sys.stdin.buffer.readline(8192))
    if phase not in ("migration","document","cleanup","export"):
        return
    limit = schedule[-1]+3000
    if parent != os.getppid():
        return
    if not -35 <= elapsed() < limit:
        if report == [True]:
            append(b"pg-progress observer clock\n")
            os._exit(65)
        return
    if report == [True]:
        append(b"pg-progress observer ready\n")
    signal.alarm(limit//1000)
    primary = Window(phase,0,schedule)
    lease = None
    signal.signal(signal.SIGTERM,lambda *_: primary.life.update(term=elapsed()))
    signal.signal(signal.SIGALRM,timeout)
    os.set_blocking(0,False)
    while os.getppid() == parent:
        line = sys.stdin.buffer.readline(8192)
        frame = json.loads(line) if line else None
        if frame and len(frame) == 2:
            pid,root = frame
            continue
        # Drain only events preceding a deadline. A queued late completion must
        # not erase a phase which was still pending when the sample was due.
        now = elapsed()
        through = frame[0] if frame else now
        if type(through) is not int:
            continue
        windows = [primary,lease] if lease else [primary]
        for window in windows:
            while window.due and window.due[0] <= through:
                window.due.popleft()
                sample(window)
                signal.setitimer(signal.ITIMER_REAL,max(0.01,(limit-elapsed())/1000))
        if frame:
            if len(frame) == 3 and phase == "migration":
                at,name,delay = frame
                if name == "disarm":
                    lease = None
                elif name in ("document","cleanup","export"):
                    lease = Window(name,at,[delay])
                    limit = max(limit,at+delay+3000)
                    signal.setitimer(signal.ITIMER_REAL,max(0.01,(limit-elapsed())/1000))
                continue
            at,stage,result,value,span = frame
            if stage not in stages or result not in results or (value is not None and type(value) is not int):
                continue
            if stage == "complete" and phase != "migration":
                return
            for window in windows:
                window.event(at,stage,result,value,span)
            continue
        if not any(w.due for w in windows) and (phase != "migration" or now >= limit-1000):
            return
        left = min([250]+[w.due[0]-now for w in windows if w.due])
        if select.select([0],[],[],left/1000)[0] and not sys.stdin.buffer.peek(1):
            return

try:
    run()
except BaseException:
    pass
`;
