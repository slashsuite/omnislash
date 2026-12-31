"""Persist only the deploying unit's systemd monitor facts."""

import json
import os
import re
import stat
import sys
from datetime import datetime, timezone

STATE = "/var/lib/omnislash-deploy-evidence"
UNIT = "omnislash-deploy.service"
OUTCOMES = {("success", "0"), ("success", "3"), ("exit-code", "1")}


def manager_facts(env):
    invocation = env["MONITOR_INVOCATION_ID"]
    result = env["MONITOR_SERVICE_RESULT"]
    status = env["MONITOR_EXIT_STATUS"]
    if (
        env["MONITOR_UNIT"] != UNIT
        or not re.fullmatch("[0-9a-f]{32}", invocation)
        or invocation == "0" * 32
        or env["MONITOR_EXIT_CODE"] != "exited"
        or (result, status) not in OUTCOMES
    ):
        raise ValueError
    return dict(version=1, unit=UNIT, invocationId=invocation,
                serviceResult=result, exitCode="exited", exitStatus=int(status))


def check_private(fd, mode):
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or info.st_mode != mode:
        raise ValueError
    if stat.S_ISREG(mode) and info.st_nlink != 1:
        raise ValueError


def encode(record):
    return (json.dumps(record, sort_keys=True) + "\n").encode()


def resync(directory, name, facts):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=directory), "rb") as existing:
        check_private(existing.fileno(), stat.S_IFREG | 0o600)
        data = existing.read(1024)
        stamp = json.loads(data)["recordedAt"]
        fmt = "%Y-%m-%dT%H:%M:%SZ"
        if datetime.strptime(stamp, fmt).strftime(fmt) != stamp:
            raise ValueError
        if data != encode(dict(facts, recordedAt=stamp)):
            raise ValueError
        os.fsync(existing.fileno())


def capture(env, path):
    facts = manager_facts(env)
    name = facts["invocationId"] + ".json"
    directory = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        check_private(directory, stat.S_IFDIR | 0o700)
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        # An anonymous inode leaves no partial file even on process death.
        flags = os.O_TMPFILE | os.O_WRONLY
        with os.fdopen(os.open(".", flags, 0o600, dir_fd=directory), "wb") as out:
            out.write(encode(dict(facts, recordedAt=stamp)))
            out.flush()
            os.fsync(out.fileno())
            try:
                os.link(f"/proc/self/fd/{out.fileno()}", name, dst_dir_fd=directory)
            except FileExistsError:
                resync(directory, name, facts)
        os.fsync(directory)
    finally:
        os.close(directory)


def main():
    try:
        if len(sys.argv) != 1:
            raise ValueError
        # DynamicUser may expose the state directory via this systemd link.
        private = "/var/lib/private/omnislash-deploy-evidence"
        path = private if os.path.islink(STATE) and os.path.realpath(STATE) == private else STATE
        capture(os.environ, path)
    except Exception:
        print("Cannot record deployment manager exit", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
