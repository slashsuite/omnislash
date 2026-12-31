"""One offline manager exchange per connected Linux sequence-packet socket."""

import json
import os
import re
import socket
import struct
import sys
from contextlib import contextmanager, suppress
from time import monotonic

from .reconcile import Evidence, UNIT, decode, require, schema, stamp

ROOT = "/var/lib/omnislash-deploy-evidence"


def remaining(deadline):
    seconds = deadline - monotonic()
    if not seconds > 0:
        raise TimeoutError
    return seconds


def authenticate(conn, local, peer, deadline, entered):
    require(type(deadline) in (int, float) and entered < deadline <= entered + 8)
    for uid in (local, peer):
        require(type(uid) is int and 0 < uid < 2**32 - 1 and uid != 65534
                and not 61184 <= uid <= 65519)
    require(local != peer and os.getuid() == os.geteuid() == local)
    require(sys.platform == "linux")
    require(conn.getsockopt(socket.SOL_SOCKET, socket.SO_DOMAIN) == socket.AF_UNIX)
    require(conn.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_SEQPACKET)
    conn.getpeername()
    pid, uid, _ = struct.unpack("iII", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require(pid > 0 and pid != os.getpid() and uid == peer)


def send(conn, deadline, packet):
    conn.settimeout(remaining(deadline))
    require(conn.send(packet) == len(packet))
    remaining(deadline)


def receive(conn, deadline, limit):
    conn.settimeout(remaining(deadline))
    # With no control buffer Linux discards passed descriptors and sets MSG_CTRUNC.
    packet, control, flags, _ = conn.recvmsg(limit, 0)
    remaining(deadline)
    require(packet and not control and not flags)
    return packet


def invocation_id(packet):
    require(re.fullmatch(b"[0-9a-f]{32}", packet) and packet != b"0" * 32)
    return packet.decode("ascii")


def canonical(data, invocation):
    schema(data, "version unit invocationId serviceResult exitCode exitStatus recordedAt")
    require(data["unit"] == UNIT and data["invocationId"] == invocation and data["exitCode"] == "exited")
    status = data["exitStatus"]
    require(type(status) is int and status in (0, 1, 3))
    require(data["serviceResult"] == ("exit-code" if status == 1 else "success"))
    stamp(data["recordedAt"], "seconds")
    packet = json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    require(len(packet) <= 1024)
    return packet


def serve(conn, *, reader, recorder, deadline):
    """Own the recorder endpoint until acknowledgement or failure."""
    entered = monotonic()
    with conn, Evidence() as files:
        authenticate(conn, recorder, reader, deadline, entered)
        invocation = invocation_id(receive(conn, deadline, 32))
        directory = files.root(ROOT, recorder)
        remaining(deadline)
        data = files.record(directory, invocation + ".json", recorder, sync=True)
        remaining(deadline)
        packet = canonical(data, invocation)
        files.check()
        send(conn, deadline, packet)
        require(receive(conn, deadline, 5) == b"CHECK")
        files.check()
        send(conn, deadline, b"OK")
    remaining(deadline)


@contextmanager
def session(conn, invocation, *, reader, recorder, deadline):
    """Yield provisional facts and a one-shot recorder check for this scope."""
    pending = True
    finished = False
    try:
        entered = monotonic()
        authenticate(conn, reader, recorder, deadline, entered)
        packet = invocation.encode("ascii")
        invocation_id(packet)
        send(conn, deadline, packet)
        response = receive(conn, deadline, 1024)
        facts = decode(response)
        require(canonical(facts, invocation) == response)
        remaining(deadline)

        def finish():
            nonlocal pending, finished
            require(pending)
            pending = False
            with conn:
                send(conn, deadline, b"CHECK")
                require(receive(conn, deadline, 2) == b"OK")
            remaining(deadline)
            finished = True
            return facts

        yield facts.copy(), finish
        require(finished)
    finally:
        if pending:
            pending = False
            # An entry or scope error is already propagating.
            with suppress(OSError):
                conn.close()


def read(conn, invocation, validate, *, reader, recorder, deadline):
    """Return facts only after local validation and the recorder's final check."""
    with session(conn, invocation, reader=reader, recorder=recorder, deadline=deadline) as (data, finish):
        require(validate(data) is True)
        return finish()
