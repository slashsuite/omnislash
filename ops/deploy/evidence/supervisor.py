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
from client import ENDPOINT, authenticate, channel, receive, remaining, require

INTERRUPTS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT)


deferred = False
cancelled = False


def interrupt(signum, _):
    global cancelled
    if deferred and signum in INTERRUPTS:
        cancelled = True
    else:
        raise InterruptedError


@contextmanager
def registering():
    # Defer cancellation without passing a blocked signal mask through exec.
    global deferred
    deferred = True
    try:
        yield
    finally:
        deferred = False
    if cancelled:
        raise InterruptedError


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
    proc = None
    try:
        with registering():
            proc = subprocess.Popen(
                ["/usr/bin/python3", "-I", "-B", LIB + "/evidence/operator.py"],
                cwd="/", env={}, start_new_session=True, umask=0o077,
                bufsize=0, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
        return capture(proc, request, deadline)
    finally:
        if proc is not None:
            with registering():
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


def owned(original):
    return os.path.samestat(original, os.lstat(ENDPOINT))


def main():
    deadline = monotonic() + 8
    for sig in INTERRUPTS:
        signal.signal(sig, interrupt)
    peer = channel(True)
    require(not os.path.lexists(ENDPOINT))
    os.umask(0o777)
    original = None
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        try:
            with registering():
                server.bind(ENDPOINT)
                original = os.lstat(ENDPOINT)
            require(stat.S_ISSOCK(original.st_mode) and original.st_uid == os.geteuid()
                    and original.st_gid == os.getegid() and not original.st_mode & 0o7777)
            os.chmod(ENDPOINT, 0o660, follow_symlinks=False)
            require(owned(original) and stat.S_IMODE(os.lstat(ENDPOINT).st_mode) == 0o660)
            server.listen(1)
            server.settimeout(remaining(deadline))
            conn, _ = server.accept()
            with conn:
                authenticate(conn, peer)
                request = receive(conn, deadline, 42)
                require(re.fullmatch(rb"[0-9a-f]{40}\n", request))
                result = decision(request, deadline)
                require(owned(original))
                conn.settimeout(remaining(deadline))
                conn.sendall(len(result).to_bytes(2, "big") + result)
                conn.shutdown(socket.SHUT_WR)
        finally:
            with registering():
                if original is not None and owned(original):
                    os.unlink(ENDPOINT)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit(1)
