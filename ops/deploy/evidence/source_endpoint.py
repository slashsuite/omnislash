"""One source-owned Linux endpoint for an offline evidence exchange."""

import ctypes
import os
import socket
import stat
import sys
from contextlib import ExitStack
from time import monotonic

from .manager_source import authenticate, remaining
from .reconcile import require


def _directory(parent):
    flags = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open("/", flags)
    try:
        for part in parent.split("/")[1:]:
            if part:
                child = os.open(part, flags, dir_fd=fd)
                os.close(fd)
                fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def _check(entry, mode, local, group):
    require(entry.st_mode == mode and entry.st_uid == local and entry.st_gid == group)


def _bind(stack, server, path, directory, name):
    # Watch the pinned directory through the first snapshot and O_PATH open.
    # Any move, removal, watch loss or queue overflow invalidates the proof.
    libc = ctypes.CDLL(None)
    watch = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    require(watch >= 0)
    try:
        moves = 0x40 | 0x80 | 0x800
        deletes = 0x200 | 0x400
        require(libc.inotify_add_watch(watch, os.fsencode(f"/proc/self/fd/{directory}"),
                                       moves | deletes) >= 0)
        previous = os.umask(0o117)
        try:
            server.bind(path)
        finally:
            os.umask(previous)
        entry = os.lstat(name, dir_fd=directory)
        pin = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=directory)
        stack.callback(os.close, pin)
        require(stat.S_ISSOCK(entry.st_mode) and os.path.samestat(entry, os.fstat(pin)))
        try:
            os.read(watch, 4096)
        except BlockingIOError:
            return pin
        raise ValueError
    finally:
        os.close(watch)


def serve_once(path, *, local, reader, group, deadline, ready, handle):
    """Caller ensures exclusive mutation, trusted ancestry, ACLs, membership and a hard stop.

    Run single-threaded because umask is process-wide. The final identity check
    and unlink are separate operations and require the same exclusive access.
    """
    entered = monotonic()
    require(sys.platform == "linux")
    require(type(deadline) in (int, float) and deadline > 0 and entered < deadline <= entered + 8)
    for pin in (local, reader, group):
        require(type(pin) is int and 0 < pin < 2**32 - 1 and pin != 65534
                and not 61184 <= pin <= 65519)
    require(local != reader and os.getuid() == os.geteuid() == local and os.getegid() == group)
    require(type(path) is str and path.startswith("/") and "\0" not in path)
    require(all(part not in ("", ".", "..") for part in path[1:].split("/")))
    parent, name = os.path.split(path)

    with ExitStack() as stack:
        directory = _directory(parent)
        stack.callback(os.close, directory)

        def check_parent():
            current = _directory(parent)
            try:
                entry = os.fstat(current)
                require(os.path.samestat(entry, os.fstat(directory)))
                _check(entry, stat.S_IFDIR | 0o710, local, group)
            finally:
                os.close(current)

        check_parent()
        try:
            os.lstat(name, dir_fd=directory)
        except FileNotFoundError:
            pass
        else:
            raise FileExistsError(path)

        server = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET))
        remaining(deadline)
        original = _bind(stack, server, path, directory, name)

        def check():
            check_parent()
            entry = os.lstat(name, dir_fd=directory)
            require(os.path.samestat(os.fstat(original), entry))
            _check(entry, stat.S_IFSOCK | 0o660, local, group)
            remaining(deadline)

        try:
            server.listen(1)
            check()
            ready()
            check()
            server.settimeout(remaining(deadline))
            conn, _ = server.accept()
            with conn:
                authenticate(conn, local, reader, deadline, entered)
                check()
                handle(conn, deadline)
                check()
        finally:
            if os.path.samestat(os.fstat(original), os.lstat(name, dir_fd=directory)):
                os.unlink(name, dir_fd=directory)
    remaining(deadline)
