import { test } from "bun:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

const setup = String.raw`
import io, math, os, socket, struct, sys
from pathlib import Path
sys.path.insert(0, root)
from evidence import reader_input as r, manager_source
clock = 100.0
r.monotonic = manager_source.monotonic = lambda: clock
request = b"0123456789abcdef" * 2 + b"deadbeef\n"
deadline = math.nextafter(108.0, 0)
frame = request + struct.pack("!d", deadline)
paths = [str(Path.cwd()/name) for name in ("listener", "manager")]
deps = dict(reader=101, owner=202, recorder=303, output=str(Path.cwd()/"output"),
            now=object(), journal=object())
result = dict(sha=request[:-1].decode(), decision="verified", runId=42, attempt=2)

def read(source, endpoints=paths):
    before = set(os.listdir("/proc/self/fd"))
    answer = r.read(source, listener_path=endpoints[0], manager_path=endpoints[1], **deps)
    assert not source.closed and before == set(os.listdir("/proc/self/fd"))
    return answer
`;

function exercise(body: string) {
  const root = resolve(import.meta.dir, "../../../ops/deploy");
  const p = Bun.spawnSync(["python3", "-I", "-B", "-c", String.raw`
import sys, tempfile, os
root, setup, body = sys.argv[1:]
with tempfile.TemporaryDirectory() as scratch:
    os.chdir(scratch)
    exec(setup)
    exec(body)
`, root, setup, body]);
  assert.equal(p.exitCode, 0, p.stderr.toString());
  assert.equal(p.stderr.toString(), "");
  assert.equal(p.stdout.toString(), "");
}

test("private frame requires exact bytes, bounded EOF and the original deadline window", () => {
  exercise(String.raw`
assert r.encode(request, deadline) == frame
assert r.encode(request, 108.0) == request + struct.pack("!d", 108.0)
def invalid(*args):
    try:
        r.encode(*args)
    except ValueError:
        return
    raise AssertionError(args)

attempts = []
socket.socket = lambda *args: attempts.append(args)
for bad in [None, True, 104, "105", 0.0, -1.0, 99.0, 100.0, math.nextafter(108.0, math.inf),
            math.inf, -math.inf, math.nan]:
    invalid(request, bad)
    if type(bad) is float:
        assert read(io.BytesIO(request + struct.pack("!d", bad))) is None
for bad in [request.upper(), request[:-1], request+b"\n", request[:-1]+b" ", b"\xff"+request[1:],
            b"g"+request[1:], request.decode(), bytearray(request), None]:
    invalid(bad, deadline)
    if type(bad) is bytes:
        assert read(io.BytesIO(bad + frame[41:])) is None
for n in range(49):
    assert read(io.BytesIO(frame[:n])) is None
for extra in [b"x", frame, b"x"*100000]:
    source = io.BytesIO(frame + extra)
    assert read(source) is None and source.tell() == 50
for bad in ["", "/", "relative", "\0abstract", "/a\0b", "//a", "/a//b", "/a/", "/./b",
            "/a/../b", "/a/.", "/a/..", b"/a", Path("/a"), None]:
    for pair in [(bad, paths[1]), (paths[0], bad)]:
        assert read(io.BytesIO(frame), pair) is None
assert read(io.BytesIO(frame), paths[:1]*2) is None
assert attempts == []
`);
});

test("both servers see the isolated pipe reader and all failures close without retry", () => {
  exercise(String.raw`
import subprocess, select
child = "root = " + repr(root) + "\n" + setup + r"""
assert sys.flags.isolated and not Path("/proc/self/environ").read_bytes()
events, clients = [], []
class Pipe:
    closed = False
    def read(self, size):
        global clock
        data = sys.stdin.buffer.read(min(size, 3))
        if not data:
            clock = deadline if fault == "input" else 101.0
        return data

class Client(socket.socket):
    def __init__(self, *args):
        super().__init__(*args)
        clients.append(self)
    def connect(self, path):
        global clock
        events.append((path, self.gettimeout()))
        super().connect(path)
        clock = deadline if fault == path else clock + 1
    def close(self):
        global clock
        super().close()
        if fault == "cleanup":
            clock = deadline

def transaction(sha, *, listener, manager, deadline, **kwargs):
    events.append((sha, struct.pack("!d", deadline), kwargs, listener.getpeername(),
                   manager.getpeername()))
    if fault == "raise":
        raise OSError
    return None if fault == "refuse" else result

socket.socket = Client
r.mediated.reconcile = transaction
answer = read(Pipe())
assert not sys.stdin.buffer.closed
assert answer is (None if fault else result)
assert all(c.fileno() == -1 for c in clients)
expected = []
if fault != "input":
    expected.append((paths[0], 7.0))
    if fault != paths[0]:
        expected.append((paths[1], 6.0))
        if fault not in (paths[1], "missing"):
            expected.append((result["sha"], frame[41:], deps, *paths))
assert events == expected, (fault, events)
"""

def run(fault):
    code = "fault = " + repr(fault) + "\n" + child
    with subprocess.Popen([sys.executable, "-I", "-B", "-c", code], env={},
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            out, err = proc.communicate(r.encode(request, deadline), timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise
        assert proc.returncode == 0 and not out and not err, (fault, out, err)
    for i, server in enumerate(servers):
        if fault != "input" and (not i or fault not in (paths[0], "missing")):
            with server.accept()[0] as conn:
                pid, _, _ = struct.unpack("iII", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                assert pid == proc.pid and conn.recv(1) == b""
        assert not select.select([server], [], [], 0)[0]

before = set(os.listdir("/proc/self/fd"))
with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as a, socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as b:
    servers = [a, b]
    for server, path in zip(servers, paths):
        server.bind(path)
        server.listen()
        server.setblocking(False)
    for fault in ("", "input", *paths, "refuse", "raise", "cleanup"):
        run(fault)
    os.unlink(paths[1])
    run("missing")
assert before == set(os.listdir("/proc/self/fd"))
try:
    os.waitpid(-1, os.WNOHANG)
except ChildProcessError:
    pass
else:
    raise AssertionError("unreaped child")
`);
});
