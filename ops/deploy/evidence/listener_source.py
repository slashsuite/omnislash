"""One offline listener exchange under the original deployment lock."""

import fcntl
import json
import os
import re
import stat
from datetime import datetime, timezone
from time import monotonic

from .manager_source import authenticate, invocation_id, receive, remaining, send
from .reconcile import Evidence, REQUEST, SHA, UNIT, classify, decode, require, schema, stamp

LISTENER = "/var/lib/omnislash-ci-deploy"
STATE = "/var/lib/omnislash"
LIMIT = 24576


def accepted(push, sha):
    schema(push, "version requestId sha source runId attempt time state")
    require(push["sha"] == sha and push["source"] == "push" and push["state"] == "accepted")
    require(re.fullmatch(REQUEST, push["requestId"]))
    for n in (push["runId"], push["attempt"]):
        require(type(n) is int and 0 < n < 2**53)
    return push["requestId"]


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def canonical(facts, sha):
    require(type(facts) is dict and facts.keys() == {"push", "claim", "receipt"})
    push, claim, r = facts["push"], facts["claim"], facts["receipt"]
    request = accepted(push, sha)
    schema(claim, "version requestId sha")
    require(claim["requestId"] == request and claim["sha"] == sha)
    schema(r, "version requestId invocationId requestedSha resolvedSha servingSha target unit "
              "startedAt finishedAt exit outcome candidate recovery")
    require(r["requestId"] == request and r["requestedSha"] == sha and
            r["target"] == "omnislash" and r["unit"] == UNIT and type(r["exit"]) is int)
    invocation_id(r["invocationId"].encode("ascii"))
    start, finish = stamp(r["startedAt"]), stamp(r["finishedAt"])
    require(stamp(push["time"]) <= start <= finish <= datetime.now(timezone.utc))
    require((finish - start).total_seconds() <= 1200)
    classify(r, sha, start, finish)
    require(all(len(encode(record)) <= 8192 for record in facts.values()))
    packet = encode(facts)
    require(len(packet) <= LIMIT)
    return packet


def state_parent(files, owner):
    fd = files.open(None, "/", directory=True)
    for part in STATE[1:].split("/"):
        fd = files.open(fd, part, directory=True)
    s = os.fstat(fd)
    require(s.st_uid == owner and s.st_mode == stat.S_IFDIR | 0o750)
    return fd


def serve(conn, *, reader, owner, deadline):
    """Hold the original flock through the final send or any failure."""
    entered = monotonic()
    with conn, Evidence() as files:
        authenticate(conn, owner, reader, deadline, entered)
        sha = receive(conn, deadline, 40).decode("ascii")
        require(re.fullmatch(SHA, sha))
        listener = files.root(LISTENER, owner)
        lock = files.open(listener, "lock", owner)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        files.check_reservation(listener, sha)
        remaining(deadline)
        push = files.record(listener, sha, owner)
        request = accepted(push, sha)
        remaining(deadline)
        state = state_parent(files, owner)
        claims = files.open(state, "deploy-claims", owner, True)
        claim = files.record(claims, request, owner)
        remaining(deadline)
        results = files.open(state, "deploy-results", owner, True)
        receipt = files.record(results, request + ".json", owner)
        remaining(deadline)
        packet = canonical(dict(push=push, claim=claim, receipt=receipt), sha)
        files.check()
        send(conn, deadline, packet)
        for phase, reply in ((b"PRELINK", b"READY"), (b"FINAL", b"OK")):
            require(receive(conn, deadline, len(phase)) == phase)
            files.check_reservation(listener, sha)
            send(conn, deadline, reply)
    remaining(deadline)


def read(conn, sha, prepare, commit, *, reader, owner, deadline):
    """Return pristine facts only after both local steps and the owner's OK."""
    entered = monotonic()
    with conn:
        authenticate(conn, reader, owner, deadline, entered)
        require(re.fullmatch(SHA, sha))
        send(conn, deadline, sha.encode("ascii"))
        packet = receive(conn, deadline, LIMIT)
        facts = decode(packet)
        require(canonical(facts, sha) == packet)
        provisional = decode(packet)
        remaining(deadline)
        require(prepare(provisional) is True)
        send(conn, deadline, b"PRELINK")
        require(receive(conn, deadline, 5) == b"READY")
        remaining(deadline)
        require(commit() is True)
        send(conn, deadline, b"FINAL")
        require(receive(conn, deadline, 2) == b"OK")
    remaining(deadline)
    return facts
