"""Private pipe input and child-owned connections for offline reconciliation."""

import math
import os
import re
import socket
import struct
from time import monotonic

from . import mediated
from .manager_source import remaining
from .reconcile import require


def _validate(request, deadline, entered):
    require(type(request) is bytes and re.fullmatch(rb"[0-9a-f]{40}\n", request))
    require(type(deadline) is float and math.isfinite(deadline)
            and deadline > 0 and entered < deadline <= entered + 8)


def encode(request, deadline):
    """Carry the supervisor's original absolute monotonic deadline."""
    _validate(request, deadline, monotonic())
    return request + struct.pack("!d", deadline)


def _frame(source):
    data = bytearray()
    while len(data) < 50:
        chunk = source.read(50 - len(data))
        require(type(chunk) is bytes)
        if not chunk:
            break
        data.extend(chunk)
    require(len(data) == 49)
    return bytes(data[:41]), struct.unpack("!d", data[41:])[0]


def _connect(conn, path, deadline):
    conn.settimeout(remaining(deadline))
    conn.connect(path)
    remaining(deadline)


def read(source, *, listener_path, manager_path, reader, owner, recorder, output, now, journal):
    """Leave the blocking pipe with its caller. The supervisor bounds blocked reads."""
    try:
        entered = monotonic()
        request, deadline = _frame(source)
        _validate(request, deadline, entered)
        remaining(deadline)
        for path in (listener_path, manager_path):
            require(type(path) is str and path.startswith("/") and "\0" not in path)
            require(all(part not in ("", ".", "..") for part in path[1:].split("/")))
        require(os.fsencode(listener_path) != os.fsencode(manager_path))

        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as listener, \
                socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as manager:
            _connect(listener, listener_path, deadline)
            _connect(manager, manager_path, deadline)
            result = mediated.reconcile(
                request[:-1].decode("ascii"), listener=listener, manager=manager,
                reader=reader, owner=owner, recorder=recorder, output=output,
                now=now, journal=journal, deadline=deadline)
        remaining(deadline)
        return result
    except Exception:
        return None
