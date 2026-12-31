import { test } from "bun:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

const evidence = resolve(import.meta.dir, "../../../ops/deploy/evidence");

function exercise(cases: string) {
  const result = Bun.spawnSync(["python3", "-I", "-B", "-c", setup + cases, evidence]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "");
}

const setup = String.raw`
import json, os, socket, stat, sys, tempfile, time, traceback
from pathlib import Path
from shutil import copyfile
from unittest.mock import patch

tmp = tempfile.TemporaryDirectory()
base = Path(tmp.name).resolve()
root = base / "records"
root.mkdir(0o700)
source = Path(sys.argv[1])
# Map this one kernel UID to distinct pins only in the disposable module.
server = os.getpid()
code = (source / "manager_source.py").read_text()
code = code.replace("/var/lib/omnislash-deploy-evidence", str(root))
code = code.replace("os.geteuid() == local", "os.geteuid() == mapped_local(local)")
code = code.replace("uid == peer", "uid == mapped(peer)")
code = code.replace("ROOT, recorder", "ROOT, os.getuid()").replace("recorder, sync=True", "owner, sync=True")
package = base / "evidence"
package.mkdir()
copyfile(source / "reconcile.py", package / "reconcile.py")
(package / "manager_source.py").write_text(code)
sys.path.insert(0, str(base))
from evidence import manager_source as m
m.mapped = lambda pin: os.getuid() if pin == (101 if os.getpid() == server else 202) else os.getuid()+1
m.mapped_local = lambda pin: os.getuid() if pin == (202 if os.getpid() == server else 101) else os.getuid()+1
m.owner = os.getuid()
ident = "ab" * 16
path = root / (ident + ".json")
facts = dict(version=1, unit="omnislash-deploy.service", invocationId=ident, exitCode="exited",
             serviceResult="success", exitStatus=0, recordedAt="2026-01-01T00:00:00Z")
def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()

def put(raw):
    path.write_bytes(raw)
    path.chmod(0o600)

put(encode(facts))
listener = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
listener.bind(str(base / "sock"))
listener.listen()
listener.settimeout(2)

def pins(**changes):
    return dict(dict(reader=101, recorder=202, deadline=time.monotonic()+2), **changes)

def reject(call):
    try:
        call()
    except (ValueError, OSError):
        return
    raise AssertionError("unexpected completion")

def run(conn, action):
    conn.settimeout(2)
    before = set(os.listdir("/proc/self/fd"))
    action(conn)
    assert conn.fileno() == -1
    assert len(os.listdir("/proc/self/fd")) == len(before)-1

def exchange(client, service):
    pid = os.fork()
    if not pid:
        try:
            listener.close()
            conn = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            conn.connect(str(base / "sock"))
            run(conn, client)
        except BaseException:
            traceback.print_exc()
            os._exit(1)
        os._exit(0)
    try:
        conn, _ = listener.accept()
        with conn:
            run(conn, service)
    finally:
        assert os.waitpid(pid, 0)[1] == 0

def fails(conn):
    reject(lambda: m.serve(conn, **pins()))

def denied(conn):
    reject(lambda: m.read(conn, ident, lambda _: True, **pins()))

def silent(conn):
    with conn:
        assert conn.recv(1025) == b""

def request(conn):
    conn.send(ident.encode())
    silent(conn)

def rights(conn, packet):
    socket.send_fds(conn, [packet], [conn.fileno()])
`;

test("all outcomes re-sync both descriptors on every exchange and require final revalidation", () => {
  exercise(String.raw`
syncs = []
sync = os.fsync
def track(fd):
    syncs.append(os.fstat(fd).st_ino)
    sync(fd)

def success(conn):
    def validate(data):
        assert data == facts
        data.clear()
        return True
    assert m.read(conn, ident, validate, **pins()) == facts

for status in (0, 3, 1):
    facts.update(exitStatus=status, serviceResult="exit-code" if status == 1 else "success")
    put(json.dumps(facts).encode() + b"\n")
    original = path.read_bytes(), path.stat().st_ctime_ns
    syncs.clear()
    with patch("os.fsync", track):
        for _ in range(2):
            exchange(success, lambda c: m.serve(c, **pins()))
    assert syncs == [path.stat().st_ino, root.stat().st_ino] * 2
    assert (path.read_bytes(), path.stat().st_ctime_ns) == original
    assert list(root.iterdir()) == [path]

def replace(data):
    assert data == facts
    path.rename(base / "old")
    put(encode(data))
    return True

exchange(lambda c: reject(lambda: m.read(c, ident, replace, **pins())), fails)
assert (base / "old").read_bytes() == original[0]
assert path.read_bytes() == encode(facts)

record = m.Evidence.record
def changed(*args, **kwargs):
    data = record(*args, **kwargs)
    path.rename(base / "before-reply")
    put(encode(data))
    return data
with patch.object(m.Evidence, "record", changed):
    exchange(request, fails)
`);
});

test("both endpoints authenticate before disclosure or access and reject unsafe pins", () => {
  exercise(String.raw`
# Give unsafe pins a matching kernel peer so only the UID policy can reject them.
with patch.object(m, "mapped", lambda pin: os.getuid()):
    for bad in [0, 65534, 61184, 65519, -1, 2**32-1, True, 101]:
        exchange(lambda c: reject(lambda: m.read(c, ident, bool, **pins(recorder=bad))), silent)
exchange(lambda c: reject(lambda: m.read(c, ident, bool, **pins(recorder=303))), silent)
def wrong_peer(conn):
    with patch.object(m.Evidence, "root", side_effect=AssertionError), patch.object(m, "receive", side_effect=AssertionError):
        reject(lambda: m.serve(conn, **pins(reader=303)))
exchange(silent, wrong_peer)
for bad in ["0"*32, "A"*32, "../", ident+"0", ident[:-1]]:
    exchange(lambda c: reject(lambda: m.read(c, bad, bool, **pins())), silent)
    def invalid(c):
        c.send(bad.encode())
        silent(c)
    exchange(invalid, fails)
`);
});

test("both sides enforce exact facts and the reader requires canonical wire bytes", () => {
  exercise(String.raw`
def fake(conn):
    with conn:
        assert conn.recv(33) == ident.encode()
        conn.send(raw)
        assert conn.recv(32) == b""

for raw in [b'{"version":1,' + encode(facts)[1:]] + [
    encode(dict(facts, **change)) for change in [
        dict(version=True), dict(unit="other"), dict(invocationId="c"*32), dict(extra=1),
        dict(exitCode="killed"), dict(exitStatus=False), dict(exitStatus=2),
        dict(serviceResult="exit-code"), dict(recordedAt="2026-01-01T00:00:00.000Z")]]:
    put(raw)
    exchange(request, fails)
    exchange(denied, fake)
    assert path.read_bytes() == raw
for raw in [encode(facts)+b"\n", b"x"*1025]:
    exchange(denied, fake)
`);
});

test("unsafe source paths and either sync failure withhold provisional facts", () => {
  exercise(String.raw`
for item, mode in [(root, 0o700), (path, 0o600)]:
    item.chmod(mode | 4)
    exchange(request, fails)
    item.chmod(mode)
m.owner += 1
exchange(request, fails)
m.owner -= 1
other = base / "other"
os.link(path, other)
exchange(request, fails)
path.unlink()
path.symlink_to(other)
exchange(request, fails)
path.unlink()
other.rename(path)
for directory in [False, True]:
    def fail(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode) == directory:
            raise OSError
    with patch("os.fsync", fail):
        exchange(request, fails)
assert path.read_bytes() == encode(facts)
`);
});

test("ancillary data, truncation, missing acknowledgement and late validation fail closed", () => {
  exercise(String.raw`
def bad_request(c):
    rights(c, ident.encode())
    silent(c)
exchange(bad_request, fails)

def bad_check(c):
    c.send(ident.encode())
    assert c.recv(1025) == encode(facts)
    c.send(b"CHECK!")
    silent(c)
exchange(bad_check, fails)

def reply(c):
    with c:
        assert c.recv(33) == ident.encode()
        c.send(encode(facts))
        assert c.recv(6) == b"CHECK"
        if mode == "rights":
            rights(c, b"OK")
        elif mode == "long":
            c.send(b"OK!")
        elif mode == "timeout":
            assert c.recv(1) == b""
for mode in ["rights", "long", "closed", "timeout"]:
    exchange(lambda c: reject(lambda: m.read(c, ident, bool, **pins(deadline=time.monotonic()+0.3))), reply)

def provisional(c):
    with c:
        assert c.recv(33) == ident.encode()
        c.send(encode(facts))
        assert c.recv(6) == b""
def late(_):
    m.monotonic = lambda: time.monotonic()+10
    return True
for callback in [lambda _: 1, late]:
    exchange(lambda c: reject(lambda: m.read(c, ident, callback, **pins())), provisional)
def late_check(c):
    check = m.Evidence.check
    def expire(files):
        check(files)
        m.monotonic = lambda: time.monotonic()+10
    with patch.object(m.Evidence, "check", expire), patch.object(m, "monotonic", time.monotonic):
        fails(c)
exchange(request, late_check)
for deadline in [0, time.monotonic()+30, float("nan")]:
    exchange(lambda c: reject(lambda: m.read(c, ident, bool, **pins(deadline=deadline))), silent)
`);
});

test("preparation leaves recorder pins open through commit and returns a pristine result", () => {
  exercise(String.raw`
def client(conn):
    packets = []
    def track(c, deadline, packet):
        packets.append(packet)
        send(c, deadline, packet)
    send = m.send
    def prepare(data):
        assert data == facts
        data.clear()
        return True
    def commit():
        assert packets == [ident.encode()] and conn.fileno() >= 0
        if change == "record":
            path.rename(base / "old-record")
            put(encode(facts))
        elif change == "directory":
            root.rename(base / "old-directory")
            root.mkdir(0o700)
            put(encode(facts))
        if change:
            reject(finish)
        else:
            assert finish() == facts
        assert conn.fileno() == -1
        reject(finish)
    def transaction():
        nonlocal finish
        with m.session(conn, ident, **pins()) as (data, finish):
            assert prepare(data) is True
            commit()
    finish = None
    with patch.object(m, "send", track):
        if change:
            reject(transaction)
        else:
            transaction()
        reject(finish)
        assert packets == [ident.encode(), b"CHECK"]
for change in [None, "record", "directory"]:
    exchange(client, fails if change else lambda c: m.serve(c, **pins()))
`);
});

test("abandonment and exceptions close without acknowledgement and invalidate finish", () => {
  exercise(String.raw`
def client(conn):
    error = RuntimeError()
    def transaction():
        nonlocal saved
        with m.session(conn, ident, **pins()) as (data, saved):
            assert mode != "entry"
            if mode == "exception":
                raise error
    saved = None
    with patch.object(m, "send", wraps=m.send) as send:
        if mode == "exception":
            try:
                close = conn.close
                def close_error():
                    close()
                    raise OSError
                with patch.object(socket.socket, "close", lambda self: close_error()):
                    transaction()
            except RuntimeError as caught:
                assert caught is error
            else:
                raise AssertionError
        else:
            reject(transaction)
        if mode == "entry":
            assert saved is None
        else:
            reject(saved)
        assert send.call_count == 1

def reply(conn):
    assert conn.recv(33) == ident.encode()
    conn.send(encode(facts) + (b" " if mode == "entry" else b""))
    silent(conn)

for mode in ["entry", "abandon", "exception"]:
    exchange(client, reply)
`);
});

test("failed finish consumes the check and cannot recover even when caught", () => {
  exercise(String.raw`
def client(conn):
    def transaction():
        nonlocal saved
        with m.session(conn, ident, **pins(deadline=12)) as (_, saved):
            if mode == "expired":
                m.monotonic = lambda: 12
            if mode == "lost":
                assert conn.recv(1) == b""
            reject(saved)
            assert conn.fileno() == -1
            m.monotonic = lambda: 10
            reject(saved)
    saved = None
    # In the late case only the budget check after close sees expiry.
    m.monotonic = lambda: 12 if mode == "late" and conn.fileno() == -1 else 10
    with patch.object(m, "send", wraps=m.send) as send:
        reject(transaction)
        reject(saved)
        assert [call.args[2] for call in send.call_args_list] == [ident.encode(), b"CHECK"]

def reply(conn):
    with conn:
        assert conn.recv(33) == ident.encode()
        conn.send(encode(facts))
        if mode == "lost":
            return
        if mode != "expired":
            assert conn.recv(6) == b"CHECK"
            if mode == "missing":
                conn.shutdown(socket.SHUT_WR)
            else:
                conn.send(b"NO" if mode == "wrong" else b"OK")
        assert conn.recv(6) == b""

for mode in ["wrong", "missing", "lost", "expired", "late"]:
    exchange(client, reply)
`);
});
