import { readFileSync } from "node:fs";
import type { Cluster } from "./cluster.ts";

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
export type Phase = keyof typeof schedules;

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

export function clusterEvent(pid: number, event: "stop" | "exit" | "signal", code?: number) {
  if (pid === observedPid) emit?.(event, "end", code);
}

// Both sides sample Linux boot time. Anchor the parent's high-resolution relative stamps once,
// even if it never gets a second turn on the event loop. /proc/uptime has 10 ms resolution.
export function observe(cluster?: Fixture, phase: Phase = "migration") {
  if (process.platform !== "linux" || emit) return idle;
  try {
    const schedule = schedules[phase];
    const limit = schedule[schedule.length - 1]! + 1000;
    const start = performance.now();
    const boot = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000;
    if (!Number.isFinite(boot) || performance.now() - start > 25) return idle;
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const child = Bun.spawn(["/usr/bin/python3", "-I", "-S", "-c", observer], {
      env: {}, stdin: "pipe", stdout: "ignore", stderr: "inherit",
    });
    child.unref();
    const sink = child.stdin;
    let count = 0;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(pulse);
      if (emit === send) {
        emit = undefined;
        attach = undefined;
        observedPid = undefined;
      }
      try { void Promise.resolve(sink.end()).catch(() => {}); } catch { /* already closed */ }
    };
    const write = (fields: unknown[]) => {
      try {
        const written = sink.write(JSON.stringify(fields) + "\n");
        if (typeof written !== "number") void written.catch(close);
        void Promise.resolve(sink.flush()).catch(close);
      } catch { close(); }
    };
    const send: Emit = (stage, result, value, span) => {
      if (emit !== send || count++ >= 1024) return;
      write([Math.round(performance.now() - start), stage, result, value, span]);
    };
    const pulse = setInterval(() => {
      if (performance.now() - start >= limit) close();
      else send("heartbeat", "end");
    }, 250).unref();
    void child.exited.then(close, close);
    observedPid = cluster?.pid;
    emit = send;
    attach = ({ pid, dir }) => {
      observedPid = pid;
      write([pid, dir]);
    };
    write([process.pid, boot, cluster?.pid, cluster?.dir, summary && summary.length <= 4096 ? summary : null, phase, schedule]);
    return () => {
      send("complete", "end");
      if (phase !== "migration") {
        close();
        // Reap before the next phase can start, including back-to-back fast leases.
        return child.exited.then(idle, idle);
      }
      // Keep observing subsequent leases if the runner has already hit the suspect budget.
      if (performance.now() - start < 19_000) close();
    };
  } catch {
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

def sample():
    out = dict(phase=phase,at=elapsed(),pid=pid if type(pid) is int else None,present=None,socket=None,query=None,backends=None)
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
        a-b if a is not None and b is not None else None for a,b in zip(current,initial)]
    out.update(end=elapsed(),pulse=pulse,events=list(events),pending=list(pending.values())[:32],lifecycle=life)
    line = ("pg-stall "+json.dumps(out,separators=(",",":"))+"\n").encode()
    if len(line)>4096:
        return
    if summary and os.path.isabs(summary) and os.path.isfile(summary):
        try:
            fd = os.open(summary,os.O_WRONLY|os.O_APPEND|os.O_NOFOLLOW|os.O_NONBLOCK)
            try:
                if stat.S_ISREG(os.fstat(fd).st_mode):
                    os.write(fd,line)
            finally:
                os.close(fd)
        except OSError:
            pass
    if select.select([], [2], [], 0)[1]:
        try:
            os.write(2,line)
        except OSError:
            pass

def run():
    global phase,parent,boot,pid,root,summary,initial,pulse,events,pending,life
    parent,boot,pid,root,summary,phase,schedule = json.loads(sys.stdin.buffer.readline(8192))
    if phase not in ("migration","document","cleanup","export"):
        return
    if parent != os.getppid() or not -35 <= elapsed() < 5000:
        return
    limit = schedule[-1]+1000
    signal.alarm(limit//1000+3)
    initial = memory()
    events = collections.deque(maxlen=32)
    pending = {}
    life = {}
    pulse = None
    # Bun sends TERM to test children on timeout. Keep only the already scheduled
    # follow-ups while the same parent lives. EOF or reparenting always ends the run.
    signal.signal(signal.SIGTERM,lambda *_: life.update(term=elapsed()))
    signal.signal(signal.SIGALRM,timeout)
    os.set_blocking(0,False)
    for due in schedule:
        while os.getppid() == parent:
            line = sys.stdin.buffer.readline(8192)
            if line:
                frame = json.loads(line)
                if len(frame) == 2:
                    pid,root = frame
                    continue
                at,stage,result,value,span = frame
                if stage not in stages or result not in results or type(at) is not int or (value is not None and type(value) is not int):
                    continue
                if stage == "complete" and phase != "migration":
                    return
                if stage == "heartbeat":
                    pulse = at
                else:
                    # A timed-out body can still be pending after later leases cycle the history.
                    if result == "begin":
                        pending[span] = [at,stage,value]
                    elif span is not None:
                        pending.pop(span,None)
                    events.append([at,stage,result,value])
                    if stage in ("stop","exit","signal","complete"):
                        life[stage] = [at,value]
                continue
            left = due-elapsed()
            if left <= 0:
                break
            if select.select([0],[],[],min(left/1000,0.25))[0] and not sys.stdin.buffer.peek(1):
                return
        if os.getppid() != parent or elapsed()>limit:
            return
        sample()
        signal.setitimer(signal.ITIMER_REAL,max(0.01,(limit+2000-elapsed())/1000))

try:
    run()
except BaseException:
    pass
`;
