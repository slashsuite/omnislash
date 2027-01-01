"""One-shot local decision client and shared Linux channel checks."""

import os
import re
import socket
import stat
import struct
import sys
from time import monotonic

DIRECTORY = "/run/omnislash-evidence"
ENDPOINT = DIRECTORY + "/decision.sock"
READER = b"omnislash-reader"
PUBLISHER = b"omnislash-publisher"


def require(ok):
    if not ok:
        raise ValueError


def number(field):
    require(re.fullmatch(rb"0|[1-9][0-9]{0,9}", field) and int(field) < 2**32 - 1)
    return int(field)


def records(path, width):
    rows = {}
    with open(path, "rb") as source:
        for line in source:
            require(line.endswith(b"\n") and not re.search(rb"[\x00-\x1f\x7f]", line[:-1]))
            fields = line[:-1].split(b":")
            name = fields[0]
            require(len(fields) == width and name and name.strip() == name and name not in rows)
            rows[name] = fields
    return rows


def static(value):
    return value not in (0, 65534) and not 61184 <= value <= 65519


def identities():
    users = records("/etc/passwd", 7)
    uids = {name: number(row[2]) for name, row in users.items()}
    gids = {name: number(row[3]) for name, row in users.items()}
    for name in (READER, PUBLISHER, b"omnislash", b"omnislash-recorder"):
        uid = uids[name]
        require(static(uid) and list(uids.values()).count(uid) == 1)
    groups = records("/etc/group", 4)
    group = gids[PUBLISHER]
    require(static(group) and list(gids.values()).count(group) == 1)
    require(number(groups[PUBLISHER][2]) == group)
    require(sum(number(row[2]) == group for row in groups.values()) == 1)
    require(groups[PUBLISHER][3] in (b"", PUBLISHER))
    return uids[READER], uids[PUBLISHER], group


def channel(server):
    require(sys.platform == "linux" and len(sys.argv) == 1)
    require(sys.flags.isolated and sys.flags.dont_write_bytecode)
    reader, publisher, group = identities()
    require(os.getuid() == os.geteuid() == (reader if server else publisher))
    require(os.getegid() == group)
    parent = os.lstat(DIRECTORY)
    require(parent.st_mode == stat.S_IFDIR | 0o710)
    require(parent.st_uid == reader and parent.st_gid == group)
    return publisher if server else reader


def authenticate(sock, expected):
    _, uid, _ = struct.unpack("iII", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require(uid == expected)


def remaining(deadline):
    seconds = deadline - monotonic()
    require(seconds > 0)
    return seconds


def receive(sock, deadline, size):
    data = bytearray()
    while len(data) < size:
        sock.settimeout(remaining(deadline))
        chunk = sock.recv(size - len(data))
        if not chunk:
            break
        data.extend(chunk)
    return bytes(data)


def main():
    deadline = monotonic() + 9
    peer = channel(False)
    request = sys.stdin.buffer.read(42)
    require(re.fullmatch(rb"[0-9a-f]{40}\n", request))
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(remaining(deadline))
        sock.connect(ENDPOINT)
        authenticate(sock, peer)
        sock.settimeout(remaining(deadline))
        sock.sendall(request)
        sock.shutdown(socket.SHUT_WR)
        header = receive(sock, deadline, 2)
        size = int.from_bytes(header, "big")
        require(len(header) == 2 and 1 <= size <= 1024)
        result = receive(sock, deadline, size + 1)
        require(len(result) == size)
    remaining(deadline)
    require(os.write(1, result) == size)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit(1)
