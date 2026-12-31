"""Isolated, one-shot reader for a trusted local supervisor."""

import os
import re
import sys
from datetime import datetime, timezone


def local_id(field):
    if not re.fullmatch(rb"0|[1-9][0-9]{0,9}", field) or int(field) >= 2**32 - 1:
        raise ValueError
    return int(field)


def identities():
    accounts = {}
    with open("/etc/passwd", "rb") as rows:
        for row in rows:
            if not row.endswith(b"\n") or re.search(rb"[\x00-\x1f\x7f]", row[:-1]):
                raise ValueError
            name, _, uid, gid, _, _, _ = row[:-1].split(b":")
            if not name or name.strip() != name or name in accounts:
                raise ValueError
            local_id(gid)
            accounts[name] = local_id(uid)

    owner = accounts[b"omnislash"]
    recorder = accounts[b"omnislash-recorder"]
    if (recorder in (0, 65534, owner, os.geteuid()) or 61184 <= recorder <= 65519
            or list(accounts.values()).count(recorder) != 1):
        raise ValueError
    return owner, recorder


def main():
    if len(sys.argv) != 1 or not sys.flags.isolated or not sys.flags.dont_write_bytecode:
        return 1
    request = b""
    while len(request) < 42:
        chunk = os.read(0, 42 - len(request))
        if not chunk:
            break
        request += chunk
    if not re.fullmatch(rb"[0-9a-f]{40}\n", request):
        return 1

    sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
    from evidence.bridge import reconcile_bytes

    owner, recorder = identities()
    result = reconcile_bytes(
        request[:-1].decode("ascii"),
        listener="/var/lib/omnislash-ci-deploy",
        state="/var/lib/omnislash",
        manager="/var/lib/private/omnislash-deploy-evidence",
        output="/var/lib/omnislash-deploy-decisions",
        owner=owner, recorder=recorder, now=datetime.now(timezone.utc),
        journal=["/usr/bin/journalctl"],
    )
    if not result or os.write(1, result) != len(result):
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Exception, KeyboardInterrupt):
        sys.exit(1)
