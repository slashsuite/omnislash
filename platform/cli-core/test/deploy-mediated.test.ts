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
import fcntl, json, os, shutil, socket, sys, time, traceback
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
for name in ("reconcile.py", "mediated.py", "listener_source.py"):
    shutil.copyfile(source/name, package/name)

# Only the scratch package maps the kernel UID to the role of each peer PID.
code = (source/"manager_source.py").read_text()
code = code.replace("os.geteuid() == local", "os.geteuid() == mapped(os.getpid(), local)")
code = code.replace("uid == peer", "uid == mapped(pid, peer)")
(package/"manager_source.py").write_text(code)
sys.path.insert(0, os.getcwd())
from evidence import mediated as m, listener_source as l, manager_source as r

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

def serve(role, fault):
    roles[os.getpid()] = 303 if fault == "shared" else role
    module = l if role == 202 else r
    module.authenticate = auth
    send = module.send
    def reply(conn, deadline, packet):
        if packet in (b"READY", b"OK"):
            locked()
            phase = "ready" if packet == b"READY" else ("listener" if role == 202 else "manager")
            if fault == phase:
                raise OSError
            if phase == "listener" and fault == "swap":
                replace(result)
        send(conn, deadline, packet)
    module.send = reply
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as conn:
        conn.connect(str(role))
        pins = {"owner" if role == 202 else "recorder": os.getuid()}
        try:
            module.serve(conn, reader=101, deadline=time.monotonic()+5, **pins)
        except (OSError, ValueError):
            if not fault:
                raise

def connect(role, fault, inherited):
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as sock:
        path = Path(str(role))
        path.unlink(missing_ok=True)
        sock.bind(str(path))
        sock.listen()
        sock.settimeout(4)
        pid = os.fork()
        if not pid:
            try:
                sock.close()
                for c in inherited:
                    c.close()
                serve(role, fault)
            except BaseException:
                traceback.print_exc()
                os._exit(1)
            os._exit(0)
        roles[pid] = 303 if fault == "shared" else role
        return pid, sock.accept()[0]

now = datetime.fromtimestamp(1767268810, timezone.utc)
journal = [sys.executable, "-I", "-c", Path("reader").read_text()]
complete = ["journal", "prepare", "PRELINK", "READY", "link", "file", "directory",
            "CHECK", "manager OK", "FINAL", "listener OK"]

def run(fault="", decision=None, **changes):
    before = set(os.listdir("/proc/self/fd"))
    a, client = connect(202, fault, [])
    b, manager = connect(303, fault, [client])
    args = dict(listener=client, manager=manager, owner=202, recorder=303, reader=101,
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

    try:
        with ExitStack() as stack:
            track(l)
            track(r)
            stack.enter_context(patch.object(os, "fsync", fsync))
            stack.enter_context(patch.object(os, "link", track_link))
            stack.enter_context(patch.object(m, "completion", check_journal))
            stack.enter_context(patch.object(m.Evidence, "__exit__", cleanup))
            stack.enter_context(patch.object(r, "monotonic", lambda: deadline if expired else time.monotonic()))
            answer = m.reconcile(sha, **args)
        assert client.fileno() == manager.fileno() == -1
    finally:
        client.close()
        manager.close()
        statuses = [os.waitpid(pid, 0)[1] for pid in (a, b)]
        assert statuses == [0, 0], statuses
    assert set(os.listdir("/proc/self/fd")) == before
    with lock.open() as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if decision:
        assert answer == dict(sha=sha, runId=42, attempt=2, decision=decision), events
        assert events == complete, events
    else:
        assert answer is None, (fault, answer)
    return events
`;

test("all direct decisions match byte for byte through durable commit and fresh replay", () => {
  for (const { f, decision } of [{ f: fixture(), decision: "verified" }, ...outcomes()]) {
    f.run(decision);
    const bytes = readFileSync(f.path(f.result));
    unlinkSync(f.path(f.result));
    exercise(`
run(decision="${decision}")
original = result.stat()
run(decision="${decision}")
assert os.path.samestat(original, result.stat())
`, f);
    assert.deepEqual(readFileSync(f.path(f.result)), bytes);
  }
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

test("visible output cannot rescue sync, revalidation, acknowledgement or cleanup failure", () => {
  exercise(`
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
