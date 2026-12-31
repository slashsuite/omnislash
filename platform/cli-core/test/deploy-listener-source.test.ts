import { test } from "bun:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fixture, outcomes, sha, requestId } from "./deploy-reconcile-fixture.ts";

function exercise(cases: string, f = fixture()) {
  const source = resolve(import.meta.dir, "../../../ops/deploy/evidence");
  const p = Bun.spawnSync(["python3", "-I", "-B", "-c", setup + cases, source, sha, requestId],
    { cwd: f.path(".") });
  assert.equal(p.exitCode, 0, p.stderr.toString());
  assert.equal(p.stdout.toString(), "");
}

const setup = String.raw`
import fcntl, json, os, shutil, socket, sys, time, traceback
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

source, sha, request = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
listener, state = Path("listener"), Path("state")
state.chmod(0o750)
lock, push = listener/"lock", listener/sha
claim = state/"deploy-claims"/request
receipt = state/"deploy-results"/(request+".json")
output = Path("output/result")
facts = {key: json.loads(path.read_bytes()) for key, path in
         zip(("push", "claim", "receipt"), (push, claim, receipt))}

# Map only the disposable modules. Keep the real kernel peer PID and UID checks.
package = Path("evidence")
package.mkdir()
shutil.copyfile(source/"reconcile.py", package/"reconcile.py")
manager = (source/"manager_source.py").read_text()
manager = manager.replace("os.geteuid() == local", "os.geteuid() == mapped(local, True)")
manager = manager.replace("uid == peer", "uid == mapped(peer, False)")
(package/"manager_source.py").write_text(manager)
code = (source/"listener_source.py").read_text()
code = code.replace('"/var/lib/omnislash-ci-deploy"', repr(str(listener.resolve())))
code = code.replace('"/var/lib/omnislash"', repr(str(state.resolve())))
code = code.replace("deadline, entered)\n        sha =", "deadline, entered)\n        owner = os.getuid()\n        sha =")
(package/"listener_source.py").write_text(code)
sys.path.insert(0, os.getcwd())
from evidence import listener_source as m, manager_source

server = os.getpid()
def mapped(pin, local):
    expected = 202 if (os.getpid() == server) == local else 101
    return os.getuid() if pin == expected else os.getuid()+1
manager_source.mapped = mapped
sock = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
sock.bind("sock")
sock.listen()
sock.settimeout(3)

def reject(action):
    try:
        action()
    except (ValueError, OSError):
        return
    raise AssertionError("unexpected success")

def exchange(client, service):
    pins = dict(reader=101, owner=202, deadline=time.monotonic()+3)
    with lock.open() as original:
        pid = os.fork()
        if not pid:
            try:
                sock.close()
                conn = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
                conn.connect("sock")
                conn.settimeout(3)
                client(conn, pins)
                assert conn.fileno() == -1
            except BaseException:
                traceback.print_exc()
                os._exit(1)
            os._exit(0)
        try:
            conn, _ = sock.accept()
            conn.settimeout(3)
            with conn:
                service(conn, pins)
                assert conn.fileno() == -1
        finally:
            assert os.waitpid(pid, 0)[1] == 0
        fcntl.flock(original, fcntl.LOCK_EX | fcntl.LOCK_NB)

def serve(conn, pins):
    m.serve(conn, **pins)

def refused(conn, pins):
    reject(lambda: serve(conn, pins))

def denied(conn, pins):
    def unexpected(*args):
        raise AssertionError("callback reached")
    reject(lambda: m.read(conn, sha, unexpected, unexpected, **pins))

def locked():
    with lock.open() as other:
        try:
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        raise AssertionError("lock released")

def transaction(fail=None, change=lambda: None, result=True):
    def client(conn, pins):
        steps = []
        with ExitStack() as stack:
            directory = os.open("output", os.O_RDONLY | os.O_DIRECTORY)
            stack.callback(os.close, directory)
            tmp = os.open(".", os.O_TMPFILE | os.O_WRONLY, 0o600, dir_fd=directory)
            stack.callback(os.close, tmp)
            def prepare(copy):
                locked()
                assert copy == facts
                copy["receipt"]["candidate"].clear()
                os.write(tmp, b"scratch")
                os.fsync(tmp)
                steps.append("prepare")
                if fail == "prepare":
                    change()
                    return result
                return True
            def commit():
                locked()
                try:
                    os.link("/proc/self/fd/"+str(tmp), output)
                except FileExistsError:
                    pass
                with output.open("rb") as visible:
                    assert visible.read() == b"scratch"
                    os.fsync(visible.fileno())
                os.fsync(directory)
                steps.append("commit")
                if fail == "commit":
                    change()
                    return result
                return True
            def read():
                return m.read(conn, sha, prepare, commit, **pins)
            if fail:
                reject(read)
            else:
                assert read() == facts
            assert steps == (["prepare"] if fail == "prepare" else ["prepare","commit"])
    return client
`;

test("pins the original lock through sync, identical replay and all direct outcomes", () => {
  exercise(String.raw`
(listener/(sha+"x.tmp")).touch()
exchange(transaction(), serve)
inode = output.stat().st_ino
exchange(transaction(), serve)
assert output.stat().st_ino == inode
`);
  for (const { f } of outcomes()) exercise("exchange(transaction(), serve)", f);
});

test("fresh scans and pinned names withhold READY or final OK after late changes", () => {
  exercise(String.raw`
def replace(path):
    saved = path.with_name("original")
    path.rename(saved)
    if saved.is_dir():
        shutil.copytree(saved, path)
    else:
        shutil.copy2(saved, path)

for phase in ("prepare", "commit"):
    for suffix in (".tmp", "-other"):
        sibling = listener/(sha+suffix)
        exchange(transaction(phase, sibling.touch), refused)
        assert output.exists() == (phase == "commit")
        sibling.unlink()
    for path in (lock, push, claim, receipt, claim.parent, receipt.parent, state, listener):
        exchange(transaction(phase, lambda: replace(path)), refused)
        assert output.exists() == (phase == "commit")
        saved = path.with_name("original")
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink()
        saved.rename(path)
`);
});

test("rejects unsafe paths, links, occupied locks and corrupt or unrelated records", () => {
  exercise(String.raw`
for path in (listener, state, claim.parent, receipt.parent, lock, push, claim, receipt):
    mode = path.stat().st_mode
    path.chmod(0o700 if path == state else 0o755)
    exchange(denied, refused)
    path.chmod(mode)
    saved = path.with_name("original")
    path.rename(saved)
    path.symlink_to(saved.name)
    exchange(denied, refused)
    path.unlink()
    saved.rename(path)
    if path.is_file():
        os.link(path, saved)
        exchange(denied, refused)
        saved.unlink()

with lock.open() as busy:
    fcntl.flock(busy, fcntl.LOCK_EX)
    def occupied(conn, pins):
        refused(conn, pins)
        fcntl.flock(busy, fcntl.LOCK_UN)
    exchange(denied, occupied)

for path in (push, claim, receipt):
    raw = path.read_bytes()
    for bad in (b"{", raw+b" "*8192, b'{"version":1,'+raw[1:]):
        path.write_bytes(bad)
        exchange(denied, refused)
    path.write_bytes(raw)
`);
});

test("both endpoints validate the correlation, times, schema and outcome", () => {
  exercise(String.raw`
def bad_packet(conn, pins):
    with conn:
        assert conn.recv(41) == sha.encode()
        conn.send(packet)
        assert conn.recv(10) == b""


for key, path, changes in (
    ("push", push, [dict(state="intent"), dict(source="manual"), dict(sha="b"*40), dict(runId=2**53),
                    dict(attempt=True), dict(requestId="../bad"), dict(time="2026-01-01T12:00:01.000Z")]),
    ("claim", claim, [dict(requestId=request.upper()), dict(sha="b"*40), dict(extra=True)]),
    ("receipt", receipt, [dict(requestId=request.upper()), dict(requestedSha="b"*40), dict(exit=False),
                          dict(invocationId="0"*32), dict(outcome="failed"), dict(unit="other"),
                          dict(finishedAt="2026-01-01T12:21:00.000Z"), dict(target="other")])):
    for change in changes:
        bad = dict(facts[key], **change)
        path.write_bytes(m.encode(bad))
        exchange(denied, refused)
        packet = m.encode({**facts, key: bad})
        exchange(denied, bad_packet)
    path.write_bytes(m.encode(facts[key]))

good = m.encode(facts)
for packet in (b"{", good+b" ", b'{"push":{},'+good[1:], m.encode(dict(facts, manager={})),
               good+b" "*24576):
    exchange(denied, bad_packet)
`);
});

test("peer pins, passed descriptors, oversized requests, phase order and loss fail closed", () => {
  exercise(String.raw`
def silent(conn, pins):
    with conn:
        assert conn.recv(41) == b""
exchange(silent, lambda c,p: refused(c, dict(p, reader=303)))
exchange(lambda c,p: denied(c, dict(p, owner=303)), silent)
exchange(silent, lambda c,p: refused(c, dict(p, deadline=time.monotonic()+9)))

def wrong_request(conn, pins):
    with conn:
        if raw is None:
            socket.send_fds(conn, [sha.encode()], [conn.fileno()])
        else:
            conn.send(raw)
        assert conn.recv(24576) == b""
for raw in (None, sha.upper().encode(), sha.encode()+b"x", b"a"):
    exchange(wrong_request, refused)

def wrong_phase(conn, pins):
    with conn:
        conn.send(sha.encode())
        assert conn.recv(24576) == m.encode(facts)
        if phase:
            conn.send(phase)
            assert conn.recv(10) == b""
for phase in (b"FINAL", b"PRELINK!", None):
    exchange(wrong_phase, refused)

def rights(conn, pins):
    with conn:
        assert conn.recv(41) == sha.encode()
        socket.send_fds(conn, [m.encode(facts)], [conn.fileno()])
        assert conn.recv(10) == b""
exchange(denied, rights)

real_send = m.send
def interrupt(conn, deadline, packet):
    if packet == stop:
        if packet == b"READY":
            packet = b"OK"
        else:
            return
    real_send(conn, deadline, packet)
for stop, phase in ((b"READY","prepare"), (b"OK","commit")):
    with patch.object(m, "send", interrupt):
        exchange(transaction(phase), serve if stop == b"OK" else refused)
    assert output.exists() == (phase == "commit")
`);
});

test("strict callbacks, sync errors and elapsed deadlines never complete", () => {
  exercise(String.raw`
def expire():
    manager_source.monotonic = lambda: float("inf")
for phase in ("prepare","commit"):
    for result in (False, 1, None):
        exchange(transaction(phase, result=result), refused)
    exchange(transaction(phase, expire), refused)

def failed_sync(conn, pins):
    sync = os.fsync
    calls = []
    def fail(fd):
        calls.append(fd)
        if len(calls) == at:
            raise OSError
        sync(fd)
    with patch.object(os, "fsync", fail):
        try:
            transaction()(conn, pins)
        except OSError:
            assert len(calls) == at
            return
        raise AssertionError
for at in (1, 2, 3):
    exchange(failed_sync, refused)
`);
});
