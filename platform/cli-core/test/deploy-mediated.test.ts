import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { fixture, outcomes, sha } from "./deploy-reconcile-fixture.ts";

function exercise(cases: string, f = fixture()) {
  const source = resolve(import.meta.dir, "../../../ops/deploy/evidence");
  const p = Bun.spawnSync(["python3", "-I", "-B", "-c", setup + cases, source, sha, f.manager, f.result],
    { cwd: f.path(".") });
  assert.equal(p.exitCode, 0, p.stderr.toString());
  assert.equal(p.stderr.toString(), "");
  assert.equal(p.stdout.toString(), "");
}

const setup = String.raw`
import errno, fcntl, json, os, select, signal, shutil, socket, struct, sys, time, traceback
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

source, sha, record, result = sys.argv[1:]
source, record, result = Path(source), Path(record), Path(result)
listener, state = Path("listener"), Path("state")
state.chmod(0o750)
lock = listener/"lock"
collision = listener/(sha+".other")
package = Path("evidence")
package.mkdir()
for name in ("reconcile.py", "mediated.py", "listener_source.py", "reader_input.py"):
    shutil.copyfile(source/name, package/name)

# Only the scratch package maps the kernel UID to the role of each peer PID.
code = (source/"manager_source.py").read_text()
code = code.replace("os.geteuid() == local", "os.geteuid() == mapped(os.getpid(), local)")
code = code.replace("uid == peer", "uid == mapped(pid, peer)")
(package/"manager_source.py").write_text(code)
sys.path.insert(0, os.getcwd())
from evidence import mediated as m, listener_source as l, manager_source as r, reader_input

l.LISTENER, l.STATE, r.ROOT = map(os.path.abspath, (listener, state, record.parent))
roles = {os.getpid(): 101}
r.mapped = lambda pid, pin: os.getuid() if roles.get(pid) == pin else -1
# Files in both disposable servers belong to this test user.
authenticate = r.authenticate
def auth(conn, local, peer, deadline, entered):
    authenticate(conn, roles[os.getpid()], peer, deadline, entered)

def replace(path):
    tmp = path.with_suffix(".new")
    shutil.copy(path, tmp)
    tmp.replace(path)

def locked():
    with lock.open() as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        raise AssertionError("lock released early")

def serve(role, fault, conn):
    if supervised:
        # Popen returns before capture writes stdin, and read connects only after EOF.
        pid, _, _ = struct.unpack("iII", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        assert pid == int(Path("launched").read_text())
        roles.clear()
        roles[pid] = 101
    roles[os.getpid()] = 303 if fault == "shared" else role
    module = l if role == 202 else r
    module.authenticate = auth
    send = module.send
    def reply(conn, deadline, packet):
        if packet in (b"READY", b"OK"):
            locked()
            phase = "ready" if packet == b"READY" else ("listener" if role == 202 else "manager")
            if fault == phase:
                if supervised:
                    Path("dropped").touch()
                raise OSError
            if phase == "listener" and fault == "swap":
                replace(result)
        send(conn, deadline, packet)
    module.send = reply
    pins = {"owner" if role == 202 else "recorder": os.getuid()}
    try:
        module.serve(conn, reader=101, deadline=time.monotonic()+5, **pins)
    except (OSError, ValueError):
        if not fault:
            raise

class StartupFailed(Exception):
    pass

def reap(pid, abort, expected=0):
    with os.fdopen(os.pidfd_open(pid), "rb", buffering=0) as handle:
        if abort:
            os.kill(pid, signal.SIGKILL)
        if not select.select([handle], [], [], 4)[0]:
            os.kill(pid, signal.SIGKILL)
            assert select.select([handle], [], [], 1)[0]
        child, status = os.waitpid(pid, os.WNOHANG)
        assert child == pid
        if not abort:
            assert os.waitstatus_to_exitcode(status) == expected, (pid, status, expected)
    roles.pop(pid, None)

def endpoint(stack, role, fault, private, inherited=()):
    path = Path(str(role)).absolute()
    path.unlink(missing_ok=True)
    if fault == "startup" and role == 303:
        path.touch()
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as sock:
        sock.settimeout(4)
        if not private:
            sock.bind(str(path))
            sock.listen()
        read, write = os.pipe()
        try:
            pid = os.fork()
        except OSError:
            os.close(read)
            os.close(write)
            raise
        if not pid:
            try:
                os.close(read)
                for c in inherited:
                    c.close()
                if private:
                    # Linux identifies the process that listened via SO_PEERCRED.
                    try:
                        sock.bind(str(path))
                    except OSError as error:
                        if fault == "startup" and role == 303 and error.errno == errno.EADDRINUSE:
                            os._exit(0)
                        raise
                    sock.listen()
                    os.write(write, b"1")
                    os.close(write)
                    conn, _ = sock.accept()
                else:
                    os.close(write)
                    sock.close()
                    conn = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
                    conn.settimeout(4)
                    conn.connect(str(path))
                with conn:
                    serve(role, fault, conn)
            except BaseException:
                traceback.print_exc()
                os._exit(1)
            os._exit(0)
        roles[pid] = 303 if fault == "shared" else role
        stack.callback(reap, pid, fault == "startup" and role == 202)
        os.close(write)
        with os.fdopen(read, "rb") as ready:
            if private:
                assert select.select([ready], [], [], 4)[0]
                if not ready.read(1):
                    raise StartupFailed(role)
                return str(path)
        return stack.enter_context(sock.accept()[0])

def read_pipe(client, manager, deadline, **args):
    read, write = os.pipe()
    with os.fdopen(read, "rb") as stream:
        with os.fdopen(write, "wb") as sender:
            sender.write(reader_input.encode((sha+"\n").encode(), deadline))
        return reader_input.read(stream, listener_path=client, manager_path=manager, **args)

private = supervised = False
now = datetime.fromtimestamp(1767268810, timezone.utc)
journal = [sys.executable, "-I", "-c", Path("reader").read_text()]
complete = ["journal", "prepare", "PRELINK", "READY", "link", "file", "directory",
            "CHECK", "manager OK", "FINAL", "listener OK"]

def run(fault="", decision=None, **changes):
    before = set(os.listdir("/proc/self/fd"))
    try:
        with ExitStack() as servers:
            client = endpoint(servers, 202, fault, private)
            manager = endpoint(servers, 303, fault, private, () if private else (client,))
            if supervised:
                return supervise(client, manager, fault)
            return transact(client, manager, fault, decision, changes)
    finally:
        assert set(os.listdir("/proc/self/fd")) == before
        assert list(roles) == [os.getpid()]
        with lock.open() as f:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)

def transact(client, manager, fault, decision, changes):
    args = dict(owner=202, recorder=303, reader=101,
                now=now, journal=journal, output=os.path.abspath("output"), deadline=time.monotonic()+4)
    args.update(changes)
    deadline = args["deadline"]
    events = []
    sync, link, completion = os.fsync, os.link, m.completion
    pinned = []
    expired = False

    def check_journal(*args, **kwargs):
        assert kwargs["deadline"] == deadline
        locked()
        completion(*args, **kwargs)
        events.append("journal")

    def fsync(fd):
        locked()
        if os.path.samestat(os.fstat(fd), result.parent.stat()):
            event = "directory"
        elif os.fstat(fd).st_nlink:
            event = "file"
        else:
            event = "prepare"
        events.append(event)
        if fault == event:
            raise OSError
        sync(fd)
        pinned.append((fd, os.fstat(fd)))
        if event == "prepare" and fault == "collision":
            collision.touch()
        if event == "directory":
            if fault == "replace":
                replace(record)
            if fault == "late collision":
                collision.touch()

    def track_link(*args, **kwargs):
        locked()
        events.append("link")
        link(*args, **kwargs)

    def track(module):
        send, receive = module.send, module.receive
        def sending(conn, bound, packet):
            assert bound == deadline
            if packet in (b"PRELINK", b"CHECK", b"FINAL"):
                events.append(packet.decode())
            send(conn, bound, packet)
        def receiving(conn, bound, limit):
            nonlocal expired
            assert bound == deadline
            packet = receive(conn, bound, limit)
            if packet == b"READY":
                events.append("READY")
            if packet == b"OK":
                events.append("manager OK" if module is r else "listener OK")
                if module is l:
                    assert len(pinned) == 3
                    for fd, saved in pinned:
                        assert os.path.samestat(saved, os.fstat(fd))
                elif fault == "budget":
                    expired = True
            return packet
        stack.enter_context(patch.object(module, "send", sending))
        stack.enter_context(patch.object(module, "receive", receiving))

    def cleanup(files, *args):
        nonlocal expired
        ExitStack.__exit__(files, *args)
        if fault == "cleanup":
            raise OSError
        if fault == "late":
            expired = True

    with ExitStack() as stack:
        track(l)
        track(r)
        stack.enter_context(patch.object(os, "fsync", fsync))
        stack.enter_context(patch.object(os, "link", track_link))
        stack.enter_context(patch.object(m, "completion", check_journal))
        stack.enter_context(patch.object(m.Evidence, "__exit__", cleanup))
        stack.enter_context(patch.object(r, "monotonic", lambda: deadline if expired else time.monotonic()))
        if private:
            answer = read_pipe(client, manager, **args)
        else:
            answer = m.reconcile(sha, listener=client, manager=manager, **args)
            assert client.fileno() == manager.fileno() == -1
    if decision:
        assert answer == dict(sha=sha, runId=42, attempt=2, decision=decision), events
        assert events == complete, events
    else:
        assert answer is None, (fault, answer)
    return events
`;

for (const mode of ["connected", "pipe"]) {
  test(`${mode} decisions match direct bytes through durable commit and fresh replay`, () => {
    for (const { f, decision } of [{ f: fixture(), decision: "verified" }, ...outcomes()]) {
      f.run(decision);
      const bytes = readFileSync(f.path(f.result));
      unlinkSync(f.path(f.result));
      exercise(`
private = ${mode === "pipe" ? "True" : "False"}
run(decision="${decision}")
original, first = result.stat(), result.read_bytes()
run(decision="${decision}")
assert os.path.samestat(original, result.stat()) and result.read_bytes() == first
`, f);
      assert.deepEqual(readFileSync(f.path(f.result)), bytes);
    }
  });
}

const guarded = String.raw`
private = True
for name in ("source_endpoint.py", "source_services.py"):
    shutil.copyfile(source/name, package/name)
from evidence import source_endpoint, source_services

paths = {}
for role in (202, 303):
    parent = Path(str(role)).absolute()
    parent.mkdir()
    parent.chmod(0o710)
    paths[role] = str(parent/"s")

class ReaderRefused(ValueError):
    pass

class DroppedAck(OSError):
    pass

def child(role, fault, deadline, write):
    roles[os.getpid()] = role
    refused = fault in ("reader", "startup")
    if refused:
        roles[os.getppid()] = 404
    module, service, pin = (
        (l, source_services.serve_listener, "owner") if role == 202 else
        (r, source_services.serve_manager, "recorder"))
    pins = {pin: os.getuid()}
    checks = []
    serve, send = module.serve, module.send

    def ready():
        os.write(write, b"1")
        os.close(write)

    def check(conn, local, peer, bound, entered):
        assert (local, peer, bound) == (os.getuid(), 101, deadline)
        try:
            auth(conn, local, peer, bound, entered)
        except ValueError as error:
            assert refused and not checks
            raise ReaderRefused from error
        checks.append(conn)

    def handle(conn, **kwargs):
        assert checks == [conn] and kwargs == dict(**pins, reader=101, deadline=deadline)
        serve(conn, **kwargs)

    def reply(conn, bound, packet):
        if packet == b"OK" and role == 202 and fault == "listener":
            locked()
            raise DroppedAck
        send(conn, bound, packet)

    source_endpoint.authenticate = module.authenticate = check
    module.serve, module.send = handle, reply
    before = set(os.listdir("/proc/self/fd"))
    try:
        assert service(paths[role], **pins, reader=101, group=os.getegid(),
                       deadline=deadline, ready=ready) is None
    except FileExistsError as error:
        assert fault == "startup" and role == 303 and error.args == (paths[role],)
        return 10
    except ReaderRefused:
        status = 11
    except DroppedAck:
        status = 12
    else:
        status = 0
    assert len(checks) == (0 if refused else 2)
    assert all(conn.fileno() == -1 for conn in checks)
    assert set(os.listdir("/proc/self/fd")) == before - {str(write)}
    return status

def start(stack, role, fault, deadline, expected):
    read, write = os.pipe()
    with os.fdopen(read, "rb") as ready:
        try:
            pid = os.fork()
        except OSError:
            os.close(write)
            raise
        if not pid:
            try:
                ready.close()
                os._exit(child(role, fault, deadline, write))
            except BaseException:
                traceback.print_exc()
                os._exit(1)
        os.close(write)
        roles[pid] = role
        stack.callback(reap, pid, False, expected)
        assert select.select([ready], [], [], r.remaining(deadline))[0]
        return ready.read(1)

def pair(fault=""):
    before = set(os.listdir("/proc/self/fd"))
    deadline = time.monotonic() + 4
    with ExitStack() as servers:
        expected = {"reader": 11, "startup": 11, "listener": 12}
        assert start(servers, 202, fault, deadline, expected.get(fault, 0)) == b"1"
        if fault == "startup":
            assert start(servers, 303, fault, deadline, 10) == b""
            # Wake the waiting listener with an unauthorized peer so it unlinks itself.
            with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as conn:
                conn.settimeout(r.remaining(deadline))
                conn.connect(paths[202])
        else:
            assert start(servers, 303, fault, deadline, 11 if fault == "reader" else 0) == b"1"
            events = transact(paths[202], paths[303], fault, None if fault else "verified",
                              dict(deadline=deadline))
            if fault:
                assert events == (complete[:-1] if fault == "listener" else [])
    assert not os.path.lexists(paths[202])
    if fault != "startup":
        assert not os.path.lexists(paths[303])
    assert set(os.listdir("/proc/self/fd")) == before and list(roles) == [os.getpid()]
    with lock.open() as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        pass
    else:
        raise AssertionError("unreaped child")
`;

test("guarded sources share the pipe deadline and replay the direct verified bytes", () => {
  const f = fixture();
  f.run("verified");
  const expected = readFileSync(f.path(f.result));
  unlinkSync(f.path(f.result));
  exercise(guarded + `
pair()
original, first = result.stat(), result.read_bytes()
pair()
assert os.path.samestat(original, result.stat()) and result.read_bytes() == first
`, f);
  assert.deepEqual(readFileSync(f.path(f.result)), expected);
});

test("guarded sources refuse a wrong reader, occupied manager path and lost final acknowledgement", () => {
  exercise(guarded + `
pair("reader")
assert not result.exists()
occupied = Path(paths[303])
occupied.write_bytes(b"keep")
original = occupied.stat()
pair("startup")
assert os.path.samestat(original, occupied.stat()) and occupied.read_bytes() == b"keep"
assert not result.exists()
occupied.unlink()
pair("listener")
assert result.exists()
`);
});

test("both channels close on invalid pins, entry budgets and early listener refusal", () => {
  exercise(`
for deadline in [None, True, float("nan"), float("inf"), time.monotonic(), time.monotonic()+10]:
    assert run("entry", deadline=deadline) == []
# Both server PIDs authenticate as the same otherwise valid static UID.
assert run("shared", owner=303) == []
for pins in [dict(reader=202), dict(recorder=101), dict(owner=0),
             dict(reader=65534), dict(recorder=61184), dict(owner=404), dict(recorder=404)]:
    assert run("pins", **pins) == []
collision.touch()
assert run("early") == []
assert not result.exists()
`);
});

test("cross-source status, chronology and journal must agree before preparation", () => {
  exercise(`
original = json.loads(record.read_bytes())
for change in [dict(exitStatus=3), dict(recordedAt="2026-01-01T11:59:59Z"),
               dict(recordedAt="2026-01-01T12:00:11Z")]:
    record.write_text(json.dumps(dict(original, **change)))
    assert run("facts") == []
record.write_text(json.dumps(original))
assert run("time", now=now.replace(second=0)) == []
Path("journal").write_text("")
assert run("journal") == []
assert not result.exists()
`);
});

test("missing READY, collisions and failed staging leave no link", () => {
  exercise(`
for fault in ("prepare", "ready", "collision"):
    assert run(fault) == complete[:2 if fault == "prepare" else 3]
    assert not result.exists()
`);
});

for (const mode of ["connected", "pipe"]) {
  test(`${mode} visible output cannot rescue sync, revalidation, acknowledgement or cleanup failure`, () => {
    exercise(`
private = ${mode === "pipe" ? "True" : "False"}
for fault, count in [("file", 6), ("directory", 7), ("replace", 8), ("manager", 8),
                     ("budget", 9), ("late collision", 10), ("listener", 10),
                     ("swap", 11), ("cleanup", 11), ("late", 11)]:
    assert run(fault) == complete[:count], fault
    assert result.exists()
    collision.unlink(missing_ok=True)
    content = result.read_bytes()
    run(decision="verified")
    assert result.read_bytes() == content
original = Path("journal").read_bytes()
Path("journal").write_bytes(b"")
assert run("bad replay") == []
assert result.read_bytes() == content
Path("journal").write_bytes(original)
result.write_text("conflict")
assert run("conflict") == complete[:5]
assert result.read_text() == "conflict"
`);
  });
}

test("failed second bind reaps both servers and leaves the pipe reader reusable", () => {
  exercise(`
private = True
try:
    run("startup")
except StartupFailed as error:
    assert error.args == (303,)
else:
    raise AssertionError("manager unexpectedly started")
assert not result.exists()
run(decision="verified")
`);
});

const supervised = String.raw`
private = supervised = True
root = Path.cwd()
Path("publisher").mkdir()
shutil.copyfile(source.parent/"publisher/client.py", "publisher/client.py")
code = (source/"supervisor.py").read_text()
(package/"supervisor.py").write_text(code.replace('"/usr/local/lib/omnislash-deploy"', repr(str(root))))

adapter = r'''
import json, os, signal, stat, sys
from datetime import datetime, timezone
from pathlib import Path

assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert os.getcwd() == "/" and sys.argv == [__file__]
assert "FIXTURE_CANARY" not in os.environ
root = Path(__file__).parents[1]
os.chdir(root)
sys.path.insert(0, str(root))
from evidence import reader_input, mediated, manager_source

roles[os.getpid()] = 101
manager_source.mapped = lambda pid, pin: os.getuid() if roles.get(pid) == pin else -1
completion = mediated.completion
def observe(*args, **kwargs):
    completion(*args, **kwargs)
    Path("completed").write_text(kwargs["deadline"].hex())
    if stall:
        # Only the descendant keeps capture waiting for EOF while the leader stalls.
        signal.alarm(3)
        if not os.fork():
            signal.alarm(3)
            assert stat.S_ISFIFO(os.fstat(1).st_mode)
            Path("descendant").write_text(str(os.getpid()))
        else:
            os.close(1)
            os.close(2)
        signal.pause()
        os._exit(2)

mediated.completion = observe
answer = reader_input.read(sys.stdin.buffer, listener_path=client, manager_path=manager,
    reader=101, owner=202, recorder=303, output=str(root/"output"),
    now=datetime.fromtimestamp(1767268810, timezone.utc), journal=journal)
if type(answer) is not dict or answer.keys() != {"attempt", "decision", "runId", "sha"}:
    sys.exit(1)
sys.stdout.buffer.write(json.dumps(answer, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii") + b"\n")
'''

def decide(fault):
    from evidence import supervisor
    assert supervisor.LIB == str(root)
    os.environ["FIXTURE_CANARY"] = "present"
    launch = supervisor.subprocess.Popen
    children = []
    def observe(*args, **kwargs):
        proc = launch(*args, **kwargs)
        children.append(proc)
        Path("launched").write_text(str(proc.pid))
        return proc

    read = os.read
    captured = bytearray()
    def observe_read(fd, size):
        data = read(fd, size)
        if children:
            captured.extend(data)
        return data

    deadline = time.monotonic() + (1 if fault == "stall" else 3)
    request = reader_input.encode((sha+"\n").encode(), deadline)
    with patch.object(supervisor.subprocess, "Popen", observe), patch.object(os, "read", observe_read):
        try:
            response = supervisor.decision(request, deadline)
        except ValueError:
            assert fault and not captured
            response = None
    finished = time.monotonic()
    proc, = children
    assert Path("completed").read_text() == deadline.hex()
    assert finished < deadline + 0.75
    try:
        os.killpg(proc.pid, 0)
    except ProcessLookupError:
        pass
    else:
        raise AssertionError("reader group survived")
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        pass
    else:
        raise AssertionError("supervisor left children")
    if fault == "stall":
        assert finished >= deadline and response is None and proc.returncode == -signal.SIGKILL
        assert not Path("/proc", Path("descendant").read_text()).exists()
        assert not result.exists()
    elif fault == "listener":
        assert Path("dropped").exists() and response is None and proc.returncode == 1
        assert result.exists()
    else:
        assert proc.returncode == 0
        assert response == b'{"attempt":2,"decision":"verified","runId":42,"sha":"' + sha.encode() + b'"}\n'

def supervise(client, manager, fault):
    for marker in ("launched", "completed", "descendant", "dropped"):
        Path(marker).unlink(missing_ok=True)
    peers = {pid: role for pid, role in roles.items() if role != 101}
    config = f"roles, client, manager, journal, stall = {peers!r}, {client!r}, {manager!r}, {journal!r}, {fault == 'stall'}\n"
    (package/"operator.py").write_text(config + adapter)
    # Only this sibling becomes a subreaper. The fixture owns both servers.
    pid = os.fork()
    if not pid:
        try:
            decide(fault)
        except BaseException:
            traceback.print_exc()
            os._exit(1)
        os._exit(0)
    reap(pid, False)
`;

for (const scenario of ["fresh replay", "lost listener OK", "stalled reader and descendant"]) {
  test(`supervised mediated decision with ${scenario}`, () => {
    const f = fixture();
    f.run("verified");
    const expected = readFileSync(f.path(f.result));
    unlinkSync(f.path(f.result));
    const cases = scenario === "fresh replay" ? `
run()
original, first = result.stat(), result.read_bytes()
run()
assert os.path.samestat(original, result.stat()) and result.read_bytes() == first
` : scenario === "lost listener OK" ? 'run("listener")' : `
run("stall")
assert not result.exists()
run()
`;
    exercise(supervised + cases, f);
    assert.deepEqual(readFileSync(f.path(f.result)), expected);
  });
}
