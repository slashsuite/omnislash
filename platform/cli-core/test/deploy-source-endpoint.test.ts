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
import os, socket, stat, struct, sys, tempfile, time, traceback
from pathlib import Path
from shutil import copyfile
from unittest.mock import patch

tmp = tempfile.TemporaryDirectory()
base = Path(tmp.name).resolve()
package = base / "evidence"
package.mkdir()
source = Path(sys.argv[1])
for module in ("source_endpoint.py", "reconcile.py"):
    copyfile(source / module, package / module)
# Only the disposable copy translates the reader pin to this user's kernel UID.
code = (source / "manager_source.py").read_text()
(package / "manager_source.py").write_text(code.replace("uid == peer", "uid == mapped(peer)"))
sys.path.insert(0, str(base))
from evidence import source_endpoint as endpoint, manager_source as manager

local, group = os.getuid(), os.getegid()
reader = 202 if local != 202 else 101
manager.mapped = lambda pin: local if pin == reader else local + 1
parent = base / "private"
parent.mkdir()
parent.chmod(0o710)
path = parent / "listener"
os.umask(0o077)

def unexpected(*args):
    raise AssertionError("unexpected dispatch")

def run(address=None, **changes):
    options = dict(local=local, group=group, reader=reader, deadline=time.monotonic()+3,
                   ready=unexpected, handle=unexpected)
    options.update(changes)
    before = set(os.listdir("/proc/self/fd"))
    try:
        assert endpoint.serve_once(str(path) if address is None else address, **options) is None
    finally:
        assert os.umask(0o077) == 0o077
        assert set(os.listdir("/proc/self/fd")) == before

def reject(error=(ValueError, OSError), **changes):
    try:
        run(**changes)
    except error:
        return
    raise AssertionError("unexpected completion")

def peer(conn):
    pid, uid, _ = struct.unpack("iII", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    assert uid == local
    return pid
`;

test("each source listens itself and exchanges one bounded packet with its reader", () => {
  exercise(String.raw`
server = os.getpid()
for role in ("listener", "recorder", "wrong", "failure", "late", "drift", "before"):
    path = parent / role
    deadline = time.monotonic()+3
    events = []
    read, write = os.pipe()
    child = os.fork()
    if not child:
        try:
            os.close(write)
            assert os.read(read, 1) == b"!"
            with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as client:
                client.settimeout(manager.remaining(deadline))
                client.connect(str(path))
                assert peer(client) == server
                if role in ("listener", "recorder"):
                    manager.send(client, deadline, b"request")
                    assert manager.receive(client, deadline, 32) == role.encode()
                assert client.recv(1) == b""
        except BaseException:
            traceback.print_exc()
            os._exit(1)
        os._exit(0)
    os.close(read)

    def ready():
        assert parent.stat().st_mode == stat.S_IFDIR | 0o710
        entry = path.lstat()
        assert entry.st_mode == stat.S_IFSOCK | 0o660
        assert (entry.st_uid, entry.st_gid) == (local, group)
        assert os.umask(0o077) == 0o077
        events.append("ready")
        os.write(write, b"!")

    def handle(conn, budget):
        assert peer(conn) == child and budget is deadline and events == ["ready"]
        events.append("handle")
        if role == "failure":
            raise RuntimeError
        if role == "late":
            manager.monotonic = lambda: deadline
        elif role == "drift":
            path.chmod(0o600)
        else:
            assert manager.receive(conn, budget, 32) == b"request"
            manager.send(conn, budget, role.encode())
            conn.close()
        return "ignored"

    def authenticate(*args):
        manager.authenticate(*args)
        if role == "before":
            parent.chmod(0o700)

    try:
        with patch.object(endpoint, "authenticate", authenticate), patch.object(manager, "monotonic", time.monotonic):
            options = dict(ready=ready, handle=handle, deadline=deadline)
            if role == "wrong":
                wrong = 303 if local != 303 else 404
                reject(ValueError, **options, reader=wrong)
            elif role in ("listener", "recorder"):
                run(**options)
            else:
                reject(dict(failure=RuntimeError, late=TimeoutError).get(role, ValueError), **options)
        assert events == (["ready"] if role in ("wrong", "before") else ["ready", "handle"])
        assert not path.exists()
        parent.chmod(0o710)
    finally:
        os.close(write)
        assert os.waitpid(child, 0)[1] == 0
`);
});

test("rejects unsafe pins, deadlines, paths, directories and stale entries before readiness", () => {
  exercise(String.raw`
for key in ("reader", "local", "group"):
    for value in (0, -1, True, 1.5, 61184, 65519, 65534, 2**32-1):
        reject(**{key: value})
reject(reader=local)
reject(local=local+1)
reject(group=group+1)
for attr in ("getuid", "geteuid"):
    with patch.object(os, attr, return_value=local+1):
        reject()
with patch.object(sys, "platform", "other"):
    reject()
for value in (True, "3", float("nan"), float("inf"), 0, time.monotonic(), time.monotonic()+9):
    reject(deadline=value)
alias = base / "alias"
alias.symlink_to(base)
for address in ("relative", "//bad", str(parent)+"/", str(parent)+"//a", str(parent)+"/./a",
                str(parent)+"/../a", str(path)+"\0", str(alias/"private"/"a")):
    reject(address=address)
for mode in (0o700, 0o770, 0o711, 0o2710):
    parent.chmod(mode)
    reject()
parent.chmod(0o710)
assert not path.exists()
for kind in ("link", "file", "dead"):
    if kind == "link":
        path.symlink_to("absent")
    elif kind == "file":
        path.touch()
    else:
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as stale:
            stale.bind(str(path))
    original = path.lstat()
    reject(FileExistsError)
    assert os.path.samestat(original, path.lstat())
    path.unlink()
`);
});

test("ambiguous snapshots and replacements survive cleanup, even across parent moves", () => {
  exercise(String.raw`
def replace():
    path.unlink()
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as other:
        other.bind(str(path))
    path.chmod(0o660)
    replacements.append(path.lstat())

real = os.lstat
def snapshot(name, **kwargs):
    if name == path.name and path.exists() and not replacements:
        replace()
    return real(name, **kwargs)

for stage in ("snapshot", "ready", "parent"):
    replacements = []
    if stage == "snapshot":
        with patch.object(os, "lstat", snapshot):
            reject(ValueError)
    elif stage == "ready":
        reject(ValueError, ready=replace)
    else:
        moved = base / "moved"
        def move():
            parent.rename(moved)
            parent.mkdir()
            parent.chmod(0o710)
            path.touch()
            replacements.append(path.lstat())
        reject(ValueError, ready=move)
        assert not (moved / path.name).exists()
    assert os.path.samestat(replacements[0], path.lstat())
    path.unlink()

with patch.object(os, "read", return_value=bytes(16)):
    reject(ValueError)
assert path.is_socket()
`);
});

test("bind failure, callback failure, expiry and accept timeout restore resources", () => {
  exercise(String.raw`
with patch.object(socket.socket, "bind", side_effect=OSError):
    reject(OSError)
def fail():
    raise RuntimeError
reject(RuntimeError, ready=fail)
assert not path.exists()
def expire():
    manager.monotonic = lambda: float("inf")
with patch.object(manager, "monotonic", time.monotonic):
    reject(TimeoutError, ready=expire)
assert not path.exists()
events = []
with patch.object(manager, "monotonic", time.monotonic):
    deadline = time.monotonic()+3
    def ready():
        events.append("ready")
        manager.monotonic = lambda: deadline - 0.01
    reject(TimeoutError, deadline=deadline, ready=ready)
assert events == ["ready"] and not path.exists()
`);
});
