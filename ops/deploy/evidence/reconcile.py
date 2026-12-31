"""Offline, single-attempt reconciliation. All configuration comes from a trusted caller."""

import fcntl
import json
import math
import os
import re
import select
import stat
import subprocess
import threading
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone

UNIT = "omnislash-deploy.service"
SHA = "[0-9a-f]{40}"
REQUEST = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
PHASE = set("sha build decisionAt journey recording startedAt finishedAt".split())


def require(condition):
    if not condition:
        raise ValueError


def unique(pairs):
    require(len(dict(pairs)) == len(pairs))
    return dict(pairs)


def decode(raw):
    return json.loads(raw.decode(), object_pairs_hook=unique)


def schema(data, fields):
    require(type(data) is dict and data.keys() == set(fields.split()))
    require(type(data["version"]) is int and data["version"] == 1)


def stamp(value, precision="milliseconds"):
    dt = datetime.fromisoformat(value.removesuffix("Z"))
    require(dt.tzinfo is None and dt.isoformat(timespec=precision) + "Z" == value)
    return dt.replace(tzinfo=timezone.utc)


def phase(data, earliest, finish):
    build, journey, recording = data["build"], data["journey"], data["recording"]
    require(build in (None, "pass", "failed"))
    decision = data["decisionAt"]
    if decision is not None:
        at = stamp(decision)
        require(earliest <= at <= finish)
        earliest = at
    if journey in (None, "missing"):
        require(data["startedAt"] is None and data["finishedAt"] is None)
        if journey is None:
            require(recording is None)
            return earliest
        require(recording in (None, "failed", "recorded"))
    else:
        require(journey in ("pass", "fail", "error") and recording in ("failed", "recorded"))
        start, end = stamp(data["startedAt"]), stamp(data["finishedAt"])
        require(earliest <= start <= end <= finish)
        earliest = end
    require(build == "pass" and decision is not None)
    return earliest


def passed(data):
    return data["journey"] == "pass" and data["recording"] == "recorded"


def classify(r, sha, start, finish):
    c, h = r["candidate"], r["recovery"]
    require(c.keys() == PHASE and h.keys() == PHASE | {"outcome"})
    resolved, serving = r["resolvedSha"], r["servingSha"]
    require(c["sha"] == resolved and (resolved is None or re.fullmatch(SHA, resolved)))
    end = phase(c, start, finish)
    phase(h, end, finish)
    outcome, recovery = r["outcome"], h["outcome"]
    if recovery == "none":
        require(all(h[k] is None for k in PHASE))
    else:
        require(re.fullmatch(SHA, h["sha"]))
    if r["exit"] == 3:
        require(outcome == "stale" and resolved and resolved != sha and recovery == "none")
        require(c["decisionAt"] and c["build"] is None and serving is None)
        return "stale-pin"
    require(resolved in (None, sha))
    if r["exit"] == 0:
        require(outcome == "pass" and resolved == serving == sha and passed(c) and recovery == "none")
        return "verified"
    require(r["exit"] == 1)
    if outcome == "failed":
        require(resolved == sha and c["journey"] == "fail")
        if recovery == "unsafe":
            require(serving == sha and all(h[k] is None for k in PHASE - {"sha"}))
            return "smoke-failed"
        require(h["sha"] != sha)
        if recovery == "verified":
            require(serving == h["sha"] and passed(h))
            return "recovery-verified"
        require(recovery == "failed" and not passed(h))
        if h["build"] == "pass":
            require(serving == h["sha"])
        else:
            require(h["decisionAt"] is None)
            require(serving is None or (h["build"] is None and serving == sha))
        return "recovery-failed"
    if outcome == "unverified":
        require(resolved == serving == sha and recovery == "none")
        require(c["journey"] in ("missing", "error", "pass") and not passed(c))
        return "unresolved"
    require(c["journey"] is None)
    if outcome == "setup-error":
        require(h["build"] is None)
        if recovery == "none":
            require(resolved == serving == sha and c["build"] == "pass" and c["decisionAt"])
        else:
            require(resolved == sha and serving is None and c["build"] is None)
            require((recovery == "checkout" and h["decisionAt"] and c["decisionAt"] is None)
                    or (recovery == "failed" and c["decisionAt"] and h["decisionAt"] is None))
    else:
        require(outcome in ("refused", "conflict") and recovery == "none" and c["decisionAt"])
        require(outcome != "conflict" or resolved is None)
        require(resolved or c["build"] is None)
        require(serving == (sha if c["build"] == "pass" else None))
    return "deploy-failed"


def completion(command, invocation, request, code, start, finish, now, *, deadline=None):
    ceiling = time.monotonic() + 5
    if deadline is not None:
        require(type(deadline) is int or (type(deadline) is float and math.isfinite(deadline)))
        require(deadline > 0)
        ceiling = min(ceiling, deadline)

    def remaining():
        seconds = ceiling - time.monotonic()
        require(seconds > 0)
        return seconds

    since = int(start.timestamp())
    until = min(int(now.timestamp()) + 1, since + 1800)
    args = [*command, "--no-pager", "--quiet", "--output=json", "--output-fields=MESSAGE,_SYSTEMD_UNIT,_SYSTEMD_INVOCATION_ID",
            f"--since=@{since}", f"--until=@{until}",
            "_SYSTEMD_UNIT=" + UNIT, "_SYSTEMD_INVOCATION_ID=" + invocation]
    raw = bytearray()
    remaining()
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            stdin=subprocess.DEVNULL)
    try:
        with proc.stdout, proc.stderr:
            pipes = [proc.stderr, proc.stdout]
            while pipes:
                ready, _, _ = select.select(pipes, [], [], remaining())
                require(ready)
                for pipe in ready:
                    remaining()
                    chunk = os.read(pipe.fileno(), 1 if pipe is proc.stderr else 8192)
                    if not chunk:
                        pipes.remove(pipe)
                    else:
                        require(pipe is proc.stdout)
                        raw.extend(chunk)
                        require(len(raw) <= 262144)
        require(proc.wait(timeout=remaining()) == 0)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=0.5)

    remaining()
    require(raw.endswith(b"\n"))
    rows = raw[:-1].split(b"\n", 512)
    require(len(rows) <= 512)
    found = []
    for line in rows:
        remaining()
        row = decode(line)
        require(row["_SYSTEMD_UNIT"] == UNIT and row["_SYSTEMD_INVOCATION_ID"] == invocation)
        message = row["MESSAGE"]
        require(type(message) is str)
        if message.startswith("deploy-complete"):
            micros = row["__REALTIME_TIMESTAMP"]
            require(re.fullmatch("[0-9]{1,20}", micros))
            logged = datetime.fromtimestamp(0, timezone.utc) + timedelta(microseconds=int(micros))
            require(finish <= logged <= now and logged.timestamp() <= until)
            found.append(message)
    require(found == [f"deploy-complete request={request} exit={code}"])
    remaining()


class Evidence(ExitStack):
    """Keep descriptors pinned and recheck names and file metadata before committing."""

    def __init__(self):
        super().__init__()
        self.paths = []

    def open(self, parent, name, owner=None, directory=False):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(name, flags | (os.O_DIRECTORY if directory else 0), dir_fd=parent)
        self.callback(os.close, fd)
        s = os.fstat(fd)
        if owner is not None:
            require(s.st_uid == owner and s.st_mode == (stat.S_IFDIR | 0o700 if directory else stat.S_IFREG | 0o600))
        if not directory:
            require(s.st_nlink == 1)
        self.paths.append((parent, name, s))
        return fd

    def root(self, path, owner):
        require(path.startswith("/") and os.path.realpath(path) == path and path != "/")
        fd = self.open(None, "/", directory=True)
        for part in path[1:].split("/"):
            fd = self.open(fd, part, directory=True)
        s = os.fstat(fd)
        require(s.st_uid == owner and s.st_mode == stat.S_IFDIR | 0o700)
        return fd

    def check(self):
        for parent, name, saved in self.paths:
            current = os.stat(name, dir_fd=parent, follow_symlinks=False)
            require(os.path.samestat(saved, current) and saved.st_mode == current.st_mode
                    and saved.st_uid == current.st_uid)
            if stat.S_ISREG(saved.st_mode):
                require(current.st_nlink == 1 and current.st_ctime_ns == saved.st_ctime_ns)

    def record(self, directory, name, owner, sync=False):
        fd = self.open(directory, name, owner)
        raw = os.read(fd, 8193)
        require(len(raw) <= 8192)
        data = decode(raw)
        if sync:
            os.fsync(fd)
            os.fsync(directory)
        return data

    def check_reservation(self, listener, sha):
        self.check()
        # Btrfs can retain a stale listing on a reused directory description.
        scan = os.open(".", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=listener)
        try:
            require(os.path.samestat(os.fstat(listener), os.fstat(scan)))
            require(not any(n.startswith((sha + ".", sha + "-")) for n in os.listdir(scan)))
        finally:
            os.close(scan)

    @contextmanager
    def prepare_output(self, output, result):
        """Stage a validated decision in this Evidence's pinned private directory."""
        name = "{sha}-{runId}-{attempt}.json".format(**result)
        data = (json.dumps(result, sort_keys=True) + "\n").encode()
        with os.fdopen(os.open(".", os.O_TMPFILE | os.O_WRONLY, 0o600, dir_fd=output), "wb") as tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            guard = threading.Lock()
            available = True

            def commit():
                nonlocal available
                with guard:
                    require(available)
                    available = False
                self.check()
                try:
                    os.link(f"/proc/self/fd/{tmp.fileno()}", name, dst_dir_fd=output)
                except FileExistsError:
                    pass
                fd = self.open(output, name, os.geteuid())
                require(os.read(fd, len(data) + 1) == data)
                os.fsync(fd)
                os.fsync(output)
                self.check()
                return True

            try:
                yield commit
            finally:
                with guard:
                    available = False

    def publish(self, output, result, listener):
        with self.prepare_output(output, result) as commit:
            self.check_reservation(listener, result["sha"])
            require(commit() is True)
            self.check_reservation(listener, result["sha"])
            return result


def reconcile(sha, *, listener, state, manager, output, owner, recorder, now, journal):
    """Return only durable decisions. Any other result requires later reconciliation."""
    try:
        require(re.fullmatch(SHA, sha))
        with Evidence() as files:
            root = files.root(listener, owner)
            lock = files.open(root, "lock", owner)
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            files.check_reservation(root, sha)
            push = files.record(root, sha, owner)
            schema(push, "version requestId sha source runId attempt time state")
            require(push["sha"] == sha and push["source"] == "push" and push["state"] == "accepted")
            request = push["requestId"]
            require(re.fullmatch(REQUEST, request))
            for n in (push["runId"], push["attempt"]):
                require(type(n) is int and 0 < n < 2**53)
            deploy = files.root(state, owner)
            claims = files.open(deploy, "deploy-claims", owner, True)
            claim = files.record(claims, request, owner)
            schema(claim, "version requestId sha")
            require(claim["requestId"] == request and claim["sha"] == sha)
            receipts = files.open(deploy, "deploy-results", owner, True)
            r = files.record(receipts, request + ".json", owner)
            schema(r, "version requestId invocationId requestedSha resolvedSha servingSha target unit "
                      "startedAt finishedAt exit outcome candidate recovery")
            require(r["requestId"] == request and r["requestedSha"] == sha and
                    r["target"] == "omnislash" and r["unit"] == UNIT and type(r["exit"]) is int)
            invocation = r["invocationId"]
            require(re.fullmatch("[0-9a-f]{32}", invocation) and invocation != "0" * 32)
            directory = files.root(manager, recorder)
            m = files.record(directory, invocation + ".json", recorder, sync=True)
            schema(m, "version unit invocationId serviceResult exitCode exitStatus recordedAt")
            require(m["unit"] == UNIT and m["invocationId"] == invocation and m["exitCode"] == "exited")
            require(type(m["exitStatus"]) is int and m["exitStatus"] == r["exit"])
            require(m["serviceResult"] == ("exit-code" if r["exit"] == 1 else "success"))
            start, finish = stamp(r["startedAt"]), stamp(r["finishedAt"])
            require(stamp(push["time"]) <= start <= finish <= now)
            require((finish - start).total_seconds() <= 1200)
            require(finish.replace(microsecond=0) <= stamp(m["recordedAt"], "seconds") <= now)
            decision = classify(r, sha, start, finish)
            completion(journal, invocation, request, r["exit"], start, finish, now)
            result = dict(sha=sha, runId=push["runId"], attempt=push["attempt"], decision=decision)
            return files.publish(files.root(output, os.geteuid()), result, root)
    except Exception:
        return None
