"""Serve one authenticated request, then remove only the socket we bound."""

import ctypes
import os
import re
import selectors
import signal
import socket
import stat
import subprocess
import sys
from contextlib import contextmanager, suppress
from time import monotonic

LIB = "/usr/local/lib/omnislash-deploy"
sys.path.insert(0, LIB + "/publisher")
from client import DIRECTORY, ENDPOINT, authenticate, channel, receive, remaining, require

INTERRUPTS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT)


cancellable = False
cancelled = False


def interrupt(signum, _):
    global cancelled
    if signum == signal.SIGALRM:
        raise TimeoutError
    if not cancelled:
        cancelled = True
        if cancellable:
            raise InterruptedError


@contextmanager
def interruptible():
    # Only blocking work may unwind. Registration and cleanup always defer
    # cancellation, including repeated signals, without masking it across exec.
    global cancellable
    try:
        cancellable = True
        require(not cancelled)
        yield
    finally:
        cancellable = False


def capture(proc, request, deadline):
    with proc.stdin:
        require(proc.stdin.write(request) == len(request))
    data = bytearray()
    with selectors.DefaultSelector() as events:
        for pipe in (proc.stdout, proc.stderr):
            events.register(pipe, selectors.EVENT_READ)
        while events.get_map():
            for key, _ in events.select(remaining(deadline)):
                pipe = key.fileobj
                chunk = os.read(pipe.fileno(), 1 if pipe is proc.stderr else 1025 - len(data))
                if not chunk:
                    events.unregister(pipe)
                else:
                    require(pipe is proc.stdout)
                    data.extend(chunk)
                    require(len(data) <= 1024)
        require(data)
        # Keep the leader waitable so its process group cannot be recycled.
        fd = os.pidfd_open(proc.pid)
        try:
            events.register(fd, selectors.EVENT_READ)
            require(events.select(remaining(deadline)))
            status = os.waitid(os.P_PIDFD, fd, os.WEXITED | os.WNOWAIT)
            require(status.si_code == os.CLD_EXITED and status.si_status == 0)
        finally:
            os.close(fd)
    return bytes(data)


def decision(request, deadline):
    # Adopt grandchildren left holding a pipe when their leader exits.
    require(ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0)  # PR_SET_CHILD_SUBREAPER
    require(not cancelled)
    proc = subprocess.Popen(
        ["/usr/bin/python3", "-I", "-B", LIB + "/evidence/operator.py"],
        cwd="/", env={}, start_new_session=True, umask=0o077,
        bufsize=0, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        with interruptible():
            return capture(proc, request, deadline)
    finally:
        signal.signal(signal.SIGALRM, interrupt)
        signal.setitimer(signal.ITIMER_REAL, 0.75)
        with suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            pipe.close()
        proc.wait()
        with suppress(ChildProcessError):
            while True:
                os.wait()
        signal.setitimer(signal.ITIMER_REAL, 0)


def bind(server):
    # The socket descriptor and its filesystem entry have different inodes.
    # Reject any removal or rename between bind and the first path snapshot.
    libc = ctypes.CDLL(None)
    watch = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    require(watch >= 0)
    try:
        moved_from, moved_to, deleted, delete_self, move_self = 0x40, 0x80, 0x200, 0x400, 0x800
        mask = moved_from | moved_to | deleted | delete_self | move_self
        require(libc.inotify_add_watch(watch, os.fsencode(DIRECTORY), mask) >= 0)
        server.bind(ENDPOINT)
        entry = os.lstat(ENDPOINT)
        try:
            os.read(watch, 4096)
        except BlockingIOError:
            require(stat.S_ISSOCK(entry.st_mode) and entry.st_uid == os.geteuid()
                    and entry.st_gid == os.getegid() and not entry.st_mode & 0o7777)
            return entry
        raise ValueError
    finally:
        os.close(watch)


def owned(original):
    return os.path.samestat(original, os.lstat(ENDPOINT))


def main():
    deadline = monotonic() + 8
    for sig in INTERRUPTS:
        signal.signal(sig, interrupt)
    address = os.environ.pop("NOTIFY_SOCKET")
    require(address.startswith("/"))
    peer = channel(True)
    require(not os.path.lexists(ENDPOINT))
    os.umask(0o777)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        original = bind(server)
        try:
            require(owned(original))
            os.chmod(ENDPOINT, 0o660, follow_symlinks=False)
            require(owned(original) and stat.S_IMODE(os.lstat(ENDPOINT).st_mode) == 0o660)
            server.listen(1)
            entry = os.lstat(ENDPOINT)
            require(os.path.samestat(original, entry) and entry.st_mode == stat.S_IFSOCK | 0o660
                    and entry.st_uid == os.geteuid() and entry.st_gid == os.getegid())
            with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as manager:
                manager.setblocking(False)
                remaining(deadline)
                require(not cancelled and manager.sendto(b"READY=1", address) == 7)
            server.settimeout(remaining(deadline))
            with interruptible():
                conn, _ = server.accept()
            with conn:
                authenticate(conn, peer)
                with interruptible():
                    request = receive(conn, deadline, 42)
                require(re.fullmatch(rb"[0-9a-f]{40}\n", request))
                result = decision(request, deadline)
                require(not cancelled and owned(original))
                conn.settimeout(remaining(deadline))
                conn.sendall(len(result).to_bytes(2, "big") + result)
                conn.shutdown(socket.SHUT_WR)
        finally:
            if owned(original):
                os.unlink(ENDPOINT)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit(1)
